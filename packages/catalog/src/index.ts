export const name = '@askai/catalog';
export * from './factories/index.ts';
export { MODULES, createRegistry, buildEntityCard } from './registry.ts';
export { CATALOG_CONFIG } from './config.ts';
export { withFaults, type Fault } from './faults.ts';
export { loadParaphrases } from './paraphrases.ts';
