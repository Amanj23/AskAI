import { createSeededStore } from './seed.ts';

const seedArg = process.argv[2];
const store = createSeededStore(seedArg ? { seed: Number(seedArg) } : {});
for (const key of store.keys()) console.log(`${key.padEnd(20)} ${store.c(key).count()}`);
console.log(`\nhash ${store.hash()}`);
