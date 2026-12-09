// Round-2 review ASTR14: Nexo's list of reasons the client may see is the versioned catalogue contract, label for label
// and in order (packages/admin-ingest/qc-public-reasons.v1.json, shared with Admin's database, its server and Nexo's API).
import { describe, expect, it } from 'vitest';
import { QC_PUBLIC_LABELS, qcPublicLabel } from './prepareQc';

const fsName = 'node:fs';
const { readFileSync } = await import(fsName) as { readFileSync: (path: URL, encoding: string) => string };
const contract = JSON.parse(readFileSync(new URL('../../../../../packages/admin-ingest/qc-public-reasons.v1.json', import.meta.url), 'utf8')) as
  { contract: string; version: number; reasons: { code: string; label: string }[] };

describe('the QC reasons catalogue contract (version 1)', () => {
  it('Prepare shows exactly the contract\'s labels, and anything else as Other', () => {
    expect(contract.contract).toBe('qc-public-reasons');
    expect(contract.version).toBe(1);
    expect([...QC_PUBLIC_LABELS]).toEqual(contract.reasons.map(r => r.label));
    for (const { label } of contract.reasons) expect(qcPublicLabel(label)).toBe(label);
    expect(qcPublicLabel('haemolysed')).toBe('Other');
  });
});
