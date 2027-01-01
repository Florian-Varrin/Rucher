import type { DestinationInput, DestinationView, MethodResult } from '@rucher/protocol';

type View = MethodResult<'state.snapshot'>['workspaces'][number]['sessions'][number];

const BRANCH = 'feature/product-cache-invalidation-and-warm-up-across-the-shop-services';

const JOB_DESTINATION: DestinationView = {
  label: BRANCH,
  place: 'shop-api · its own worktree',
  note: `${BRANCH} is already checked out elsewhere: the work lands in that folder`,
};

export const PROPOSAL_DESTINATION: DestinationInput = {
  name: 'feature/audit-of-the-product-cache-expiry-times',
  from: 'develop',
  repos: ['shop-api', 'shop-web'],
};

const PROPOSAL_VIEW: DestinationView = {
  label: PROPOSAL_DESTINATION.name,
  place: 'from develop · in shop-api, shop-web',
};

export function withDestinations(view: View): View {
  return {
    ...view,
    jobs: view.jobs.map((job) => ({ ...job, destination: JOB_DESTINATION })),
    pending: view.pending.map((item) => {
      if (item.job) return { ...item, destination: JOB_DESTINATION };
      const proposed = view.proposals.find((one) => item.id === `proposal:${one.id}`);
      return proposed?.fields?.destination ? { ...item, destination: PROPOSAL_VIEW } : item;
    }),
  };
}

export const DESTINATION_APPLIES: MethodResult<'apply.status'> = {
  repos: [
    {
      repo: '/home/dev/shop/shop-api',
      label: `shop-api on ${BRANCH}`,
      lock: null,
      queue: [],
      stack: [
        {
          id: 1,
          request: 1,
          session: '0f8c1a2e-5b7d-4c3a-9e21-6d4f8a0b2c11',
          agent: 'redis-client',
          state: 'applied',
          repos: [{ repo: '/home/dev/shop/shop-api', files: ['src/cache.ts'] }],
        },
      ],
    },
  ],
};
