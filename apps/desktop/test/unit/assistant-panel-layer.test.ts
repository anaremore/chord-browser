/**
 * In the smallest window at a larger interface size the assistant's panel lies over part of the sidebar (#797): nothing
 * the sidebar raises, its resize edge among it, is hit through the panel, and a peeking sidebar still goes over it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { zIndex } from '@chord/tokens';
import { describe, expect, it } from 'vitest';

const sheet = (name: string) => readFileSync(join(import.meta.dirname, '../../src/renderer/shell', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** A rule's level: `var(--z-…)`, or that and a number more. */
function level(name: string, selector: string): number {
  const rule = sheet(name).match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`))?.[1];
  const z = rule?.match(/z-index:\s*(?:calc\()?var\(--z-(\w+)\)(?:\s*\+\s*(\d+)\))?;/);
  if (!z) throw new Error(`${name}: no level for ${selector}`);
  return zIndex[z[1] as keyof typeof zIndex] + Number(z[2] ?? 0);
}

describe('the assistant’s panel in a window too narrow for it beside the sidebar', () => {
  it('lies over the sidebar’s resize edge, and under a sidebar that peeks', () => {
    const panel = level('Assistant.module.css', '.panel');
    expect(panel).toBeGreaterThan(level('App.module.css', '.resizeHandle'));
    expect(panel).toBeLessThan(level('App.module.css', '.window[data-sidebar=\'collapsed\'][data-peek] .sidebar'));
  });
});
