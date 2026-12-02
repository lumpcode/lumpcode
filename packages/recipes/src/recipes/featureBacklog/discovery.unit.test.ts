import { describe, expect, it } from 'vitest';
import { resolveFeatureBacklogDiscoveryOptions } from './discovery';

describe('resolveFeatureBacklogDiscoveryOptions', () => {
    it('defaults to dev and feature', () => {
        expect(resolveFeatureBacklogDiscoveryOptions({})).toEqual({
            primaryDiscoveryBranch: 'dev',
            itemDiscoveryBranchPrefix: 'feature',
        });
    });

    it('rejects a prefix or primary branch that ends with a slash', () => {
        expect(() =>
            resolveFeatureBacklogDiscoveryOptions({ itemDiscoveryBranchPrefix: 'feature/' }),
        ).toThrow(/trailing \//);
        expect(() =>
            resolveFeatureBacklogDiscoveryOptions({ primaryDiscoveryBranch: 'dev/' }),
        ).toThrow(/trailing \//);
    });
});

