import { mkdir, writeFile } from 'node:fs/promises';

// A dedicated visual tour, independent of failure diagnostics. Capture only
// known safe pages from the disposable test stack; never key creation pages,
// filled password forms, browser storage, request traces or environment files.
export function createJourneyCapture(directory) {
  const chapters = new Map();
  return async function capture(page, name, description) {
    if (!/^(user|workspace-admin|operator)\/\d{2}-[a-z0-9-]+$/.test(name) || chapters.has(name)) {
      throw Error('Invalid or duplicate journey screenshot name');
    }
    const [chapter, filename] = name.split('/');
    await mkdir(directory + '/' + chapter, { recursive: true });
    const path = chapter + '/' + filename + '.png';
    const sensitive = page.locator('input[type="password"], input[autocomplete="one-time-code"]');
    // Keep an empty native login form legible. Never capture a filled one.
    const emptyLogin = name === 'user/02-native-login';
    if (emptyLogin && !await sensitive.evaluateAll(inputs => inputs.every(input => !input.value))) {
      throw Error('Refusing to capture a filled login form');
    }
    await page.screenshot({
      path: directory + '/' + path,
      // A native modal backdrop covers the viewport, not a stitched full page.
      fullPage: !(await page.locator('#author-dialog[open]').isVisible()),
      animations: 'disabled',
      mask: emptyLogin ? [] : [sensitive],
      maskColor: '#808080',
    });
    chapters.set(name, { path, description });
    const index = ['# Hoverseer CI journeys', '', 'Actual Playwright screenshots from the disposable full-stack test. All identities and workflow inputs are synthetic.', ''];
    for (const [title, heading] of [['user', 'Workspace user'], ['workspace-admin', 'Workspace administrator'], ['operator', 'Deployment administrator']]) {
      index.push('## ' + heading, '');
      for (const [key, frame] of [...chapters].sort(([a], [b]) => a.localeCompare(b))) {
        if (key.startsWith(title + '/')) index.push('![' + frame.description + '](' + frame.path + ')', '', frame.description, '');
      }
    }
    await writeFile(directory + '/README.md', index.join('\n') + '\n');
  };
}
