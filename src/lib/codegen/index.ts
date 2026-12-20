import type { AutomationGenerationInput, AutomationGenerationResult } from './types';
import { prepareAutomationProject } from './validation';
import { generatePlaywrightTypeScript } from './playwright-ts';
import { generatePlaywrightJava } from './playwright-java';
import { generatePestBrowser } from './pest-browser';
import {generateAppiumTypeScript} from "./appium-ts";
import { generatePestApi } from './pest-api';
export * from './types';
export { createProjectZip } from './archive';
export function generateAutomationProject(input:AutomationGenerationInput):AutomationGenerationResult {
  const project=prepareAutomationProject(input);
  if(!project.capability.supported)return {target:input.target,files:[],capability:project.capability,metadata:project.metadata,commands:[]};
  const generators={'playwright-ts':generatePlaywrightTypeScript,'playwright-java-junit':generatePlaywrightJava,'pest-browser':generatePestBrowser,'pest-laravel-api':generatePestApi,'appium-ts':generateAppiumTypeScript};
  return {target:input.target,files:generators[input.target](project),capability:project.capability,metadata:project.metadata,commands:['cp .env.example .env',...(input.target.startsWith('pest')?['composer install --no-interaction']:[]),...(['playwright-ts','pest-browser','appium-ts'].includes(input.target)?['npm install',...(project.hasBrowser?['npx playwright install '+project.browser]:[])]:[]),'npm test','npm run upload']};
}
