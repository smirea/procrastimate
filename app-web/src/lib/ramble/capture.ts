import { DEVICE_PROTOCOL_PREFIX } from 'shared/auth.ts';
import {
	RAMBLE_FINAL_COMMIT_MS,
	RAMBLE_FRAME_BYTES,
	RAMBLE_SAMPLE_RATE,
	RAMBLE_SOCKET_PATH,
	RAMBLE_SOCKET_PROTOCOL,
	RAMBLE_STOP_WAIT_MARGIN_MS,
	rambleServerMessageSchema,
	type RambleClientMessage,
} from 'shared/ramble/protocol.ts';
import type { RambleOutline } from 'shared/ramble/outline.ts';
import { voiceCapture, type DictationChoice } from 'shared/dictation.ts';
import { NativeDictation, speechRecognitionConstructor, type DictationEnd } from '../dictation.ts';
import { installId } from '../device.ts';
import { nodeAddress } from '../nodes.ts';
import { reportError } from '../sentry.ts';
import { joinTranscript } from 'shared/ramble/transcript.ts';

export type CaptureStop = 'stopped' | 'denied' | 'unsupported' | 'error' | 'unavailable' | 'limit';

/** The projects and labels shared to the user to edit, which their own node cannot read and so is told by name. */
export type SharedNames = { projects: readonly string[]; labels: readonly string[] };

export type RambleListen = {
	typed: boolean;
	stop: () => void;
};

const WORKLET = `
class RamblePCM extends AudioWorkletProcessor {
	constructor() {
		super();
		this.step = sampleRate / ${RAMBLE_SAMPLE_RATE};
		this.frac = 0;
		this.fill = 0;
		this.pending = new Int16Array(${RAMBLE_FRAME_BYTES / 2});
	}
	process(inputs) {
		const channel = inputs[0] && inputs[0][0];
		if (!channel) return true;
		let index = this.frac;
		let peak = 0;
		while (index < channel.length) {
			const sample = Math.max(-1, Math.min(1, channel[Math.floor(index)] || 0));
			peak = Math.max(peak, Math.abs(sample));
			this.pending[this.fill++] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
			if (this.fill === ${RAMBLE_FRAME_BYTES / 2}) {
				this.port.postMessage(this.pending.buffer, [this.pending.buffer]);
				this.pending = new Int16Array(${RAMBLE_FRAME_BYTES / 2});
				this.fill = 0;
			}
			index += this.step;
		}
		this.frac = index - channel.length;
		this.port.postMessage({ level: peak });
		return true;
	}
}
registerProcessor('ramble-pcm', RamblePCM);
`;

export function listenRamble(options: {
	choice: DictationChoice;
	online: boolean;
	shared: SharedNames;
	onText: (text: string, partialStart: number) => void;
	onStop: (reason: CaptureStop, message?: string) => void;
	onLevel?: (level: number) => void;
	/** Gemini Live's tasks so far, on the `gemini` engine. */
	onOutline?: (outline: RambleOutline) => void;
}): RambleListen {
	const plan = voiceCapture(options.choice, options.online, speechRecognitionConstructor() !== null);
	if (plan.capture === 'typed') return { typed: true, stop() {} };
	if (plan.capture === 'speech') return options.online ? speechThenSocket(options) : speech(options);
	return socket({ ...options, engine: plan.engine === 'gemini' ? 'gemini' : 'elevenlabs' });
}

/**
 * Brave and some Chromium builds expose SpeechRecognition but fail at once with a network error, which stopped the mic
 * the moment it was tapped. A native session that fails before hearing anything moves to the ramble socket instead.
 */
function speechThenSocket(options: Omit<Parameters<typeof socket>[0], 'engine'>): RambleListen {
	let heard = false;
	let fallback: RambleListen | null = null;
	const native = speech({
		onLevel: options.onLevel,
		onText: (text, partialStart) => {
			heard = true;
			options.onText(text, partialStart);
		},
		onStop: (reason, message) => {
			if (!heard && !fallback && (reason === 'error' || reason === 'unsupported')) {
				fallback = socket({ ...options, engine: 'elevenlabs' });
			} else options.onStop(reason, message);
		},
	});
	return { typed: false, stop: () => (fallback ?? native).stop() };
}

function speech(options: {
	onText: (text: string, partialStart: number) => void;
	onStop: (reason: CaptureStop, message?: string) => void;
	onLevel?: (level: number) => void;
}): RambleListen {
	const level = options.onLevel ? speechLevel(options.onLevel) : null;
	const dictation = new NativeDictation(
		text => {
			level?.heard();
			options.onText(text, text.length);
		},
		(reason: DictationEnd) => {
			level?.stop();
			options.onStop(reason);
		},
	);
	dictation.start(() => {
		const Ctor = speechRecognitionConstructor();
		return Ctor ? new Ctor() : null;
	});
	return { typed: false, stop: () => dictation.stop() };
}

function socket(options: {
	engine: 'elevenlabs' | 'gemini';
	shared: SharedNames;
	onText: (text: string, partialStart: number) => void;
	onStop: (reason: CaptureStop, message?: string) => void;
	onLevel?: (level: number) => void;
	onOutline?: (outline: RambleOutline) => void;
}): RambleListen {
	const id = installId();
	let stopped = false;
	let userStop = false;
	let heard = false;
	let committed = '';
	let partial = '';
	let audio: AudioContext | null = null;
	let stream: MediaStream | null = null;
	let socket: WebSocket | null = null;
	const publish = () => {
		heard = true;
		const joined = joinTranscript(committed, partial);
		options.onText(joined.text, joined.partialStart);
	};
	const finish = (reason: CaptureStop, message?: string) => {
		if (stopped) return;
		stopped = true;
		socket?.close();
		stream?.getTracks().forEach(track => track.stop());
		void audio?.close();
		options.onStop(reason, message);
	};
	// Ramble runs on the user's own node, which holds their names, their day's count, and the transcription key.
	const open = ({ url, token }: { url: URL; token: string }) => {
		if (stopped) return;
		url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
		if (options.engine === 'gemini') url.searchParams.set('engine', 'gemini');
		for (const name of options.shared.projects) url.searchParams.append('project', name);
		for (const name of options.shared.labels) url.searchParams.append('label', name);
		// A socket carries no header, so the node's token goes as a subprotocol, as the sync socket's does.
		socket = new WebSocket(url, [RAMBLE_SOCKET_PROTOCOL, `${DEVICE_PROTOCOL_PREFIX}${id}`, `bearer.${token}`]);
		socket.binaryType = 'arraybuffer';
		socket.onmessage = event => {
			if (typeof event.data !== 'string') return;
			let parsed: unknown;
			try {
				parsed = JSON.parse(event.data);
			} catch {
				return;
			}
			const read = rambleServerMessageSchema.safeParse(parsed);
			if (!read.success) return;
			const message = read.data;
			switch (message.type) {
				case 'started':
					heard = true;
					return;
				case 'partial':
					partial = message.text;
					return publish();
				case 'committed':
					committed = joinTranscript(committed, message.text).text;
					partial = '';
					return publish();
				case 'outline':
					return options.onOutline?.(message.outline);
				case 'error':
					return finish(message.code === 'daily-limit' ? 'limit' : 'unavailable', message.message);
				case 'ended':
					return finish('stopped');
				default: {
					const unreachable: never = message;
					return unreachable;
				}
			}
		};
		socket.onclose = () =>
			finish(
				userStop || heard ? 'stopped' : 'unavailable',
				userStop || heard ? undefined : 'Ramble needs a connection',
			);
		void startMic(socket, options.onLevel).then(
			opened => {
				if (stopped) {
					opened.stream.getTracks().forEach(track => track.stop());
					void opened.audio.close();
					return;
				}
				audio = opened.audio;
				stream = opened.stream;
			},
			(error: unknown) => {
				if (isPermissionError(error))
					return finish('denied', 'The microphone is off. You can type the ramble instead.');
				reportError(error);
				finish('error', 'Could not open the microphone');
			},
		);
	};
	nodeAddress(null, RAMBLE_SOCKET_PATH).then(open, () => finish('unavailable', 'Ramble needs a connection'));
	return {
		typed: false,
		stop() {
			userStop = true;
			stream?.getTracks().forEach(track => track.stop());
			if (socket && socket.readyState === WebSocket.OPEN) {
				socket.send(JSON.stringify({ type: 'stop' } satisfies RambleClientMessage));
				setTimeout(() => finish('stopped'), RAMBLE_FINAL_COMMIT_MS[options.engine] + RAMBLE_STOP_WAIT_MARGIN_MS);
			} else finish('stopped');
		},
	};
}

const isPermissionError = (error: unknown) =>
	error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'NotFoundError');

async function startMic(socket: WebSocket, onLevel?: (level: number) => void) {
	const stream = await navigator.mediaDevices.getUserMedia({
		audio: { echoCancellation: true, noiseSuppression: true },
	});
	let audio: AudioContext | null = null;
	try {
		audio = new AudioContext();
		const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
		try {
			await audio.audioWorklet.addModule(url);
		} finally {
			URL.revokeObjectURL(url);
		}
		const source = audio.createMediaStreamSource(stream);
		const node = new AudioWorkletNode(audio, 'ramble-pcm');
		node.port.onmessage = (event: MessageEvent<ArrayBuffer | { level: number }>) => {
			if (socket.readyState !== WebSocket.OPEN) return;
			if (event.data instanceof ArrayBuffer) socket.send(event.data);
			else onLevel?.(event.data.level);
		};
		source.connect(node);
		return { audio, stream };
	} catch (error) {
		stream.getTracks().forEach(track => track.stop());
		void audio?.close();
		throw error;
	}
}

/**
 * The browser recognizer reports no audio level. Chromium shares the mic, so the waveform reads its own stream, opened
 * only after the recognizer hears something, so a meter can never cause the fail-before-hearing fallback. WebKit
 * (only `webkitSpeechRecognition`) may stop recognition when a second capture opens, so there each recognized update
 * pulses the bars instead.
 */
function speechLevel(onLevel: (level: number) => void) {
	const webkit = !('SpeechRecognition' in window);
	let stopMeter: (() => void) | null = null;
	let pulse: ReturnType<typeof setTimeout> | undefined;
	return {
		heard() {
			if (!webkit) {
				stopMeter ??= meter(onLevel);
				return;
			}
			onLevel(0.2 + Math.random() * 0.35);
			clearTimeout(pulse);
			pulse = setTimeout(() => onLevel(0), 160);
		},
		stop() {
			clearTimeout(pulse);
			stopMeter?.();
		},
	};
}

/** A meter that cannot open leaves the waveform idle and never stops the recognizer. */
function meter(onLevel: (level: number) => void): () => void {
	let stopped = false;
	let frame = 0;
	let close = () => {};
	void navigator.mediaDevices
		?.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
		.then(stream => {
			close = () => stream.getTracks().forEach(track => track.stop());
			if (stopped) return close();
			const audio = new AudioContext();
			close = () => {
				stream.getTracks().forEach(track => track.stop());
				void audio.close();
			};
			const analyser = audio.createAnalyser();
			analyser.fftSize = 1024;
			audio.createMediaStreamSource(stream).connect(analyser);
			const samples = new Float32Array(analyser.fftSize);
			const read = () => {
				analyser.getFloatTimeDomainData(samples);
				let peak = 0;
				for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
				onLevel(peak);
				frame = requestAnimationFrame(read);
			};
			read();
		})
		.catch(() => {});
	return () => {
		stopped = true;
		cancelAnimationFrame(frame);
		close();
	};
}
