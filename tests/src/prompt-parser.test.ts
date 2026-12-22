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
  it('decides an approval named by id, among several', () => {
    const v = parseApprovalPrompt('approve ap-4d5e6f', [g1, g2]);
    assert.equal(v.kind, 'decision');
    if (v.kind === 'decision') {
      assert.equal(v.approval.id, 'ap-4d5e6f');
      assert.equal(v.decision, 'approved');
    }
  });

  it('decides the single pending approval from Egyptian Arabic "موافق"', () => {
    const v = parseApprovalPrompt('موافق', [g1]);
    assert.equal(v.kind, 'decision');
    if (v.kind === 'decision') assert.equal(v.decision, 'approved');
  });

  it('understands "تمام وافق" and "approved, go ahead"', () => {
    for (const text of ['تمام وافق', 'approved, go ahead', 'LGTM']) {
      const v = parseApprovalPrompt(text, [g1]);
      assert.equal(v.kind, 'decision', text);
    }
  });

  it('records nothing when several are pending and none is named', () => {
    const v = parseApprovalPrompt('موافق', [g1, g2]);
    assert.equal(v.kind, 'ambiguous');
    if (v.kind === 'ambiguous') assert.equal(v.pending.length, 2);
  });

  it('picks the one named by gate when several are pending', () => {
    const v = parseApprovalPrompt('approve G2', [g1, g2, skill]);
    assert.equal(v.kind, 'decision');
    if (v.kind === 'decision') assert.equal(v.approval.id, g2.id);
  });

  it('picks the one named by feature slug', () => {
    const v = parseApprovalPrompt('موافق على contact-form', [g1, g2]);
    assert.equal(v.kind, 'decision');
    if (v.kind === 'decision') assert.equal(v.approval.id, g1.id);
  });

  it('rejects with a reason', () => {
    const v = parseApprovalPrompt('reject G1: needs a phone field', [g1, g2]);
    assert.equal(v.kind, 'decision');
    if (v.kind === 'decision') {
      assert.equal(v.decision, 'rejected');
      assert.equal(v.note, 'needs a phone field');
    }
  });

  it('treats a negated approval as a rejection, with an Arabic reason', () => {
    const v = parseApprovalPrompt('مش موافق عشان ناقص الموبايل', [g1]);
    assert.equal(v.kind, 'decision');
    if (v.kind === 'decision') {
      assert.equal(v.decision, 'rejected');
      assert.equal(v.note, 'ناقص الموبايل');
    }
  });

  it('ignores questions, unrelated text, and long vague messages', () => {
    assert.equal(parseApprovalPrompt('should I approve G1?', [g1]).kind, 'none');
    assert.equal(parseApprovalPrompt('ايه رأيك نوافق؟', [g1]).kind, 'none');
    assert.equal(parseApprovalPrompt('add a dark mode toggle to the header', [g1]).kind, 'none');
    assert.equal(parseApprovalPrompt('the client said they would probably approve the colors once they see the full mockups next week', [g1]).kind, 'none');
    assert.equal(parseApprovalPrompt('approve', []).kind, 'none');
  });

  it('does not match an id that is not pending', () => {
    assert.equal(parseApprovalPrompt('approve ap-000000', [g1, g2]).kind, 'ambiguous');
  });
});
