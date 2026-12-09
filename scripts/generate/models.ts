import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Swift types that are Codable but not generated, each with why it stays hand-written. Any other is a model the
 * shared schemas should define, so the run fails until it moves there or joins this list.
 */
const HAND_WRITTEN: Record<string, string> = {
	JSONValue: 'Any JSON value, which no schema names.',
	NameHit: 'Generic over the matched item, which JSON Schema cannot express.',
	ContentState: "A Live Activity's state, which ActivityKit encodes on the device and never syncs.",
	RambleMessage: 'The Ramble socket frame, decoded only inside the capture session.',
	Pin: "An iOS tab bar pin, kept in this device's UserDefaults and never synced.",
	WidgetData: "The iOS widgets' copy of the user's lists, written to this device's app group and never synced.",
	Checked: 'A row the iOS widgets just checked off, kept in WidgetData for a moment so it leaves struck through.',
	QueuedUpload: 'A file in the iOS upload queue, with how far its upload got, kept on this device and never synced.',
	RecentPick: "A place picked in the iOS Location sheet, kept in this device's UserDefaults and never synced.",
	FeedbackCatalog: 'The iOS App Group project catalog written for Feedback in other team apps, never synced.',
	FeedbackCatalogProject: 'A project entry inside FeedbackCatalog, kept on-device in the shared App Group.',
	FeedbackCatalogSection: 'A section entry inside FeedbackCatalogProject, kept on-device in the shared App Group.',
	FeedbackCatalogOwner: 'Minimal {id, name} owner metadata inside FeedbackCatalogProject (never carries email).',
	FeedbackAttachmentRef: 'An attachment descriptor inside FeedbackInboxPost written by Feedback on iOS.',
	FeedbackPlace: 'Destination project/section/space inside FeedbackInboxPost written by Feedback on iOS.',
	FeedbackInboxPost: 'A post envelope written to the shared App Group inbox by Feedback on iOS and ingested locally.',
	FeedbackPendingName:
		'Per-task on-device record of a pending virgin Gemini rename queued after local Feedback ingest.',
};

const DECLARATION =
	/^\s*(?:public |private |fileprivate |internal )?(?:struct|enum) (\w+)(?:<[^>]*>)?:[^{]*\b(?:Codable|Decodable|Encodable)\b/gm;

export function handWrittenModels(root: string, folders: string[]): string[] {
	const found: string[] = [];
	for (const folder of folders) {
		for (const file of readdirSync(join(root, folder), { recursive: true }).map(String)) {
			if (!file.endsWith('.swift') || file.split('/').includes('Generated')) continue;
			const text = readFileSync(join(root, folder, file), 'utf8');
			for (const match of text.matchAll(DECLARATION)) {
				if (!HAND_WRITTEN[match[1]!]) found.push(`${relative(root, join(root, folder, file))}: ${match[1]}`);
			}
		}
	}
	return found;
}
