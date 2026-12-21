import { config } from 'dotenv';

import { main } from './main';

config({ quiet: true });

main().catch((error) => {
  console.error('Unexpected error:', error);
  process.exit(1);
});
