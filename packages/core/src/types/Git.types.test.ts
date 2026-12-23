import { describe, expectTypeOf, it } from 'vitest';

import type { Git } from './index';

/** Shape of `FollowupContext<CV, RV, AO>` (lands in followup-api); only its being an object matters here. */
type FollowupContextShape = { name: string; variables: Record<string, string> };

describe('Git<C> (git-input)', () => {
  it('defaults C to never', () => {
    expectTypeOf<Git>().toEqualTypeOf<Git<never>>();
  });

  it('Git<FollowupContextShape> is assignable to Git, so a kit helper taking `git: Git` accepts both', () => {
    expectTypeOf<Git<FollowupContextShape>>().toExtend<Git>();
    const helper = (git: Git) => git.push({ to: 'feature/x' });
    expectTypeOf(helper).parameter(0).toEqualTypeOf<Git>();
    expectTypeOf<Parameters<typeof helper>[0]>().toEqualTypeOf<Git<never>>();
  });

  it('commit returns { committed }, push takes optional { to, force }', () => {
    expectTypeOf<Git['commit']>().returns.toEqualTypeOf<Promise<{ committed: boolean }>>();
    expectTypeOf<Git['push']>().parameter(0).toEqualTypeOf<{ to?: string; force?: boolean } | undefined>();
    expectTypeOf<Git['fetch']>().parameter(0).toEqualTypeOf<string[] | undefined>();
  });
});
