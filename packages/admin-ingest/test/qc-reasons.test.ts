// Round-2 review ASTR14: the writer's catalogue is the versioned contract qc-public-reasons.v1.json, code for code and
// label for label, in order. Admin's database (db/admin test), its server (frontends/admin), Nexo's API (tests/dual-ui)
// and Nexo's Prepare (frontends/nexo) are held to the same file.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { QC_PUBLIC_REASONS, QC_PUBLIC_REASON_LABELS, QC_REASON_CATALOGUE_VERSION, isQcPublicLabel, isQcPublicReason } from '../src/index.js';

const contract = JSON.parse(readFileSync(new URL('../qc-public-reasons.v1.json', import.meta.url), 'utf8')) as
  { contract: string; version: number; reasons: { code: string; label: string }[] };

describe('the QC reasons catalogue contract', () => {
  it('is version 1 with five unique codes and labels', () => {
    expect(contract.contract).toBe('qc-public-reasons');
    expect(contract.version).toBe(QC_REASON_CATALOGUE_VERSION);
    expect(new Set(contract.reasons.map(r => r.code)).size).toBe(contract.reasons.length);
    expect(new Set(contract.reasons.map(r => r.label)).size).toBe(contract.reasons.length);
  });
  it('the writer\'s codes and labels are the contract\'s', () => {
    expect([...QC_PUBLIC_REASONS]).toEqual(contract.reasons.map(r => r.code));
    expect(QC_PUBLIC_REASONS.map(code => QC_PUBLIC_REASON_LABELS[code])).toEqual(contract.reasons.map(r => r.label));
    for (const { code, label } of contract.reasons) { expect(isQcPublicReason(code)).toBe(true); expect(isQcPublicLabel(label)).toBe(true); }
    expect(isQcPublicReason('Haemolysed sample')).toBe(false);
    expect(isQcPublicLabel('haemolysed')).toBe(false);
  });
});
