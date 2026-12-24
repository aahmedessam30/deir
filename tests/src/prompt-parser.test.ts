import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseApprovalPrompt, type Approval } from '@deir/core';

const ap = (id: string, kind: Approval['kind'], feature?: string): Approval => ({
  id, kind, title: `${kind} ${feature ?? ''}`, requested_by: 'chief-of-staff', requested_at: '2026-12-19T10:00:00Z', status: 'pending',
  ...(feature ? { feature } : {}),
});

const g1 = ap('ap-1a2b3c', 'G1', 'contact-form');
const g2 = ap('ap-4d5e6f', 'G2', 'checkout');
const skill = ap('ap-777aaa', 'skill');

describe('prompt parser: decisions from the human\'s own words', () => {
  it('decides the approval named by id, gate or feature slug, or the single pending one, in English and Arabic', () => {
    const cases: [string, Approval[], Approval, 'approved' | 'rejected', string?][] = [
      ['approve ap-4d5e6f', [g1, g2], g2, 'approved'],
      ['موافق', [g1], g1, 'approved'],
      ['تمام وافق', [g1], g1, 'approved'],
      ['approved, go ahead', [g1], g1, 'approved'],
      ['LGTM', [g1], g1, 'approved'],
      ['approve G2', [g1, g2, skill], g2, 'approved'],
      ['موافق على contact-form', [g1, g2], g1, 'approved'],
      ['reject G1: needs a phone field', [g1, g2], g1, 'rejected', 'needs a phone field'],
      // A negated approval is a rejection, with the Arabic reason as the note.
      ['مش موافق عشان ناقص الموبايل', [g1], g1, 'rejected', 'ناقص الموبايل'],
    ];
    for (const [text, pending, approval, decision, note] of cases) {
      const v = parseApprovalPrompt(text, pending);
      assert.equal(v.kind, 'decision', text);
      if (v.kind !== 'decision') continue;
      assert.equal(v.approval.id, approval.id, text);
      assert.equal(v.decision, decision, text);
      if (note) assert.equal(v.note, note, text);
    }
  });

  it('records nothing for questions, unrelated or vague text, an unknown id, or several pending and none named', () => {
    const cases: [string, Approval[], 'none' | 'ambiguous'][] = [
      ['should I approve G1?', [g1], 'none'],
      ['ايه رأيك نوافق؟', [g1], 'none'],
      ['add a dark mode toggle to the header', [g1], 'none'],
      ['the client said they would probably approve the colors once they see the full mockups next week', [g1], 'none'],
      ['approve', [], 'none'],
      ['approve ap-000000', [g1, g2], 'ambiguous'],
      ['موافق', [g1, g2], 'ambiguous'],
    ];
    for (const [text, pending, kind] of cases) {
      const v = parseApprovalPrompt(text, pending);
      assert.equal(v.kind, kind, text);
      if (v.kind === 'ambiguous') assert.equal(v.pending.length, 2, text);
    }
  });
});
