import Flame from 'phosphor-svelte/lib/Flame';
import MapPin from 'phosphor-svelte/lib/MapPin';
import Tag from 'phosphor-svelte/lib/Tag';
import type { Label } from 'shared/model.ts';
import { isActivePriority } from 'shared/priorities.ts';
import type { DateKey } from 'shared/task.ts';
import { clock } from './clock.svelte.ts';

export const labelIcon = (label: Pick<Label, 'place' | 'priority'> | undefined, today: DateKey = clock.today) =>
	label?.place ? MapPin : label && isActivePriority(label, today) ? Flame : Tag;
