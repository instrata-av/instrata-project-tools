// Icons for the three kinds of project note (Wiki Notes).
import { Users, MapPin, Lightbulb } from 'lucide-react';
import type { NoteKind } from '../../lib/projectNotes';

export const KIND_ICON: Record<NoteKind, typeof Users> = { meeting: Users, site_visit: MapPin, thought: Lightbulb };
