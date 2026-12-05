import { describe, expect, it, vi } from 'vitest';
import { parseFeatureWorkflow } from './desc';

describe('parseFeatureWorkflow', () => {
    it('returns undefined when workflow is omitted', () => {
        expect(parseFeatureWorkflow('alpha', { name: 'alpha' })).toBeUndefined();
    });

    it('normalizes order and drops impl when directImpl is present', () => {
        expect(parseFeatureWorkflow('alpha', {
            workflow: ['directImpl', 'impl', 'testImpl', 'req'],
        })).toEqual(['req', 'testImpl', 'directImpl']);
    });

    it('normalizes manualReq before later stages', () => {
        expect(parseFeatureWorkflow('alpha', {
            workflow: ['testImpl', 'manualReq'],
        })).toEqual(['manualReq', 'testImpl']);
    });

    it('keeps manualReq and warns once when req is also present', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(parseFeatureWorkflow('alpha', {
            workflow: ['req', 'manualReq', 'testImpl'],
        })).toEqual(['manualReq', 'testImpl']);
        expect(parseFeatureWorkflow('beta', {
            workflow: ['req', 'manualReq'],
        })).toEqual(['manualReq']);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[0]).toMatch(/both "req" and "manualReq".*using "manualReq"/);
        warnSpy.mockRestore();
    });

    it('rejects a string workflow', () => {
        expect(() => parseFeatureWorkflow('alpha', { workflow: 'tdd' })).toThrow(
            /workflow" must be an array of stages/,
        );
    });

    it('rejects unknown and duplicate stages', () => {
        expect(() => parseFeatureWorkflow('alpha', { workflow: ['nope'] })).toThrow(
            /unknown stage "nope"/,
        );
        expect(() => parseFeatureWorkflow('alpha', { workflow: ['req', 'req'] })).toThrow(
            /duplicate stages/,
        );
    });

    it('warns once when the desc.yml field manualReq is present', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        parseFeatureWorkflow('alpha', { manualReq: true });
        parseFeatureWorkflow('beta', { manualReq: false });
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0]?.[0]).toContain('manualReq');
        warnSpy.mockRestore();
    });
});

