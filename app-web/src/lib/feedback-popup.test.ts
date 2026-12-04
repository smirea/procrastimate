import { describe, expect, test } from 'bun:test';
import type { FeedbackProject } from 'shared/api/contract.ts';
import { FEEDBACK_DRAFT, feedbackDestination, parseDraftMessage } from './feedback-popup.ts';

const stefan = { id: 'u-stefan', name: 'Stefan', kind: 'human' as const, ownerId: null };
const alice = { id: 'u-alice', name: 'Alice', kind: 'human' as const, ownerId: null };

const project = (id: string, name: string, owner: FeedbackProject['owner'] = null): FeedbackProject => ({
	id,
	name,
	icon: null,
	owner,
	top: true,
	sections: [],
});

const all = [
	project('p-own-1', 'Groceries'),
	project('p-own-2', 'Pandemic'),
	project('p-shared-1', 'Pandemic', stefan),
	project('p-shared-2', 'Website', stefan),
];

describe('feedback popup protocol and project selection', () => {
	test('a draft names one project, and one from a package before 1.14 posts to the first of its list', () => {
		const image = { full: new Blob(['f']), thumb: new Blob(['t']), width: 1, height: 1 };
		const base = { type: FEEDBACK_DRAFT, nonce: 'n-1', title: 'T', image, report: '{}' };
		expect(parseDraftMessage({ ...base, project: 'Website', projects: ['Pandemic'] }, 'n-1')?.project).toBe('Website');
		expect(parseDraftMessage({ ...base, projects: [' ', 'Pandemic', 'Website'] }, 'n-1')?.project).toBe('Pandemic');
	});

	test('accepts only well-formed draft messages carrying the popup nonce', () => {
		const full = new Blob(['full'], { type: 'image/jpeg' });
		const thumb = new Blob(['thumb'], { type: 'image/jpeg' });
		const valid = {
			type: FEEDBACK_DRAFT,
			nonce: 'n-1',
			title: 'Board Feedback: 1 change',
			app: 'Pandemic Legacy S2',
			project: 'Pandemic',
			projects: ['Pandemic', 'Website'],
			image: { full, thumb, width: 800, height: 600 },
			report: '{"items":[]}',
		};
		expect(parseDraftMessage(valid, 'n-1')?.title).toBe('Board Feedback: 1 change');
		expect(parseDraftMessage(valid, 'wrong-nonce')).toBeNull();
		expect(
			parseDraftMessage({ ...valid, image: { full: 'not-a-blob', thumb, width: 800, height: 600 } }, 'n-1'),
		).toBeNull();
		expect(parseDraftMessage({ ...valid, project: undefined, projects: [] }, 'n-1')).toBeNull();
		expect(parseDraftMessage({ ...valid, project: undefined, projects: undefined }, 'n-1')).toBeNull();
		const save = new File(['{}'], 'save.json', { type: 'application/json' });
		expect(parseDraftMessage({ ...valid, files: [save] }, 'n-1')?.files).toEqual([save]);
		expect(parseDraftMessage(valid, 'n-1')?.files).toEqual([]);
		expect(parseDraftMessage({ ...valid, files: ['save.json'] }, 'n-1')).toBeNull();
	});

	test('a draft keeps a well-formed title suggestion and still posts without a malformed one', () => {
		const image = { full: new Blob(['f']), thumb: new Blob(['t']), width: 1, height: 1 };
		const base = {
			type: FEEDBACK_DRAFT,
			nonce: 'n-1',
			title: 'Board Feedback: 1 change',
			projects: ['P'],
			image,
			report: '{}',
		};
		const titleSuggestion = { subject: 'Board Feedback', count: 1, prompt: '- On Button "Info": Bigger' };
		expect(parseDraftMessage({ ...base, titleSuggestion }, 'n-1')?.titleSuggestion).toEqual(titleSuggestion);
		const malformed = parseDraftMessage({ ...base, titleSuggestion: { ...titleSuggestion, count: 0 } }, 'n-1');
		expect(malformed?.title).toBe('Board Feedback: 1 change');
		expect(malformed?.titleSuggestion).toBeUndefined();
	});

	test('posts to the named project, matched by id or by name with the user’s own first, within one space when named', () => {
		const to = (options: { project: string; space?: string }) => {
			const found = feedbackDestination(all, alice, options);
			return 'project' in found ? found.project.id : found.error;
		};
		expect(to({ project: 'pandemic' })).toBe('p-own-2');
		expect(to({ project: 'p-shared-1' })).toBe('p-shared-1');
		expect(to({ project: 'Pandemic', space: stefan.id })).toBe('p-shared-1');
		expect(to({ project: 'Missing' })).toBe('ProcrastiMate has no project named "Missing" that Alice can add to');
	});

	test('the app’s section is matched ignoring case, or created only in the user’s own project', () => {
		const own = { ...all[1]!, sections: [{ id: 's-1', name: 'VelociPod' }] };
		const shared = { ...all[2]!, sections: [{ id: 's-2', name: 'VelociPod' }] };
		const place = (projects: FeedbackProject[], project: string, section?: string) => {
			const found = feedbackDestination(projects, alice, { project, section });
			return 'place' in found ? found.place : found.error;
		};
		expect(place([own], own.name, 'velocipod')).toEqual({ projectId: own.id, sectionId: 's-1' });
		expect(place([own], own.name, 'ShopALotl')).toEqual({ projectId: own.id, sectionName: 'ShopALotl' });
		expect(place([own], own.name)).toEqual({ projectId: own.id });
		expect(place([shared], shared.name, 'velocipod')).toEqual({ projectId: shared.id, sectionId: 's-2' });
		expect(place([shared], shared.name, 'ShopALotl')).toEqual({ projectId: shared.id });
	});

	test('a project shared by its sections takes the post in the app’s section, else its only one, else none', () => {
		const one = { ...all[3]!, top: false, sections: [{ id: 's-pm', name: 'ProcrastiMate' }] };
		const two = { ...one, sections: [...one.sections, { id: 's-abm', name: 'a better me' }] };
		const place = (project: FeedbackProject, section?: string) => {
			const found = feedbackDestination([project], alice, { project: project.name, section });
			return 'place' in found ? found.place : found.error;
		};
		expect(place(one, 'Other')).toEqual({ projectId: one.id, sectionId: 's-pm' });
		expect(place(two, 'a better me')).toEqual({ projectId: one.id, sectionId: 's-abm' });
		expect(place(two, 'Other')).toBe('Alice can add to Website only in ProcrastiMate, a better me, not in Other');
	});
});
