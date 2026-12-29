import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { mergeVersionFlags } from '../src/lib/snapshot-versions';
import { emptyData } from '../src/lib/seed';

describe('mergeVersionFlags', () => {
  it('reprend lossVersion et inventoryCycleVersion du distant dans un cache ancien', () => {
    const cached = emptyData();
    delete cached.lossVersion;
    delete cached.inventoryCycleVersion;
    cached.reserveVersion = 1;
    const remote = { ...emptyData(), lossVersion: 1, inventoryCycleVersion: 1, reserveVersion: 1 };
    const merged = mergeVersionFlags(cached, remote);
    expect(merged.lossVersion).toBe(1);
    expect(merged.inventoryCycleVersion).toBe(1);
    // Le cache d'origine n'est pas muté et ses données sont conservées.
    expect(cached.lossVersion).toBeUndefined();
    expect(merged.products).toBe(cached.products);
  });

  it('ne fait jamais reculer une version', () => {
    const cached = { ...emptyData(), calculationVersion: 3 };
    const remote = { ...emptyData(), calculationVersion: 2 };
    expect(mergeVersionFlags(cached, remote).calculationVersion).toBe(3);
  });
});

describe('aucun jargon technique visible', () => {
  it('src/ ne contient aucun message SQL, migration ou installation dans la base', () => {
    const banned = /fichier SQL|mise à jour SQL|migration «|installée dans la base|Supabase SQL|livraison_complete\.sql|confirmation du serveur|base de données/i;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx|json)$/.test(name) && banned.test(readFileSync(path, 'utf8'))) offenders.push(path);
      }
    };
    walk(join(process.cwd(), 'src'));
    expect(offenders).toEqual([]);
  });
});
