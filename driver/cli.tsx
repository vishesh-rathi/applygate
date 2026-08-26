/**
 * ApplyGate — terminal entry point.
 * Usage: npm run driver [path/to/resume.pdf]
 */

import React from 'react';
import { render } from 'ink';
import fs from 'node:fs';
import { loadEnv, ConfigError } from './env.js';
import { App } from './app.js';

const DEFAULT_RESUME = 'fixture/Sneha Ahmed.pdf';

function main(): void {
  let env;
  try {
    env = loadEnv();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`\n${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }

  const argResume = process.argv[2];
  const resumePath = argResume ?? (fs.existsSync(DEFAULT_RESUME) ? DEFAULT_RESUME : undefined);

  const { waitUntilExit } = render(<App env={env} resumePath={resumePath} />);
  waitUntilExit()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}

main();
