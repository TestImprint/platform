import type { PreparedProject } from './types';
import { generatePest } from './pest-api';
export function generatePestBrowser(project:PreparedProject){return generatePest(project,true);}
