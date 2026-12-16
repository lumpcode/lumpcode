import * as path from 'node:path';
import * as os from 'node:os';

export const AUTH_FILE_PATH = path.join(os.homedir(), '.lumpcode', 'auth.json');

/** Default cron for `lumpcode start` and adopted start-daemons. */
export const DEFAULT_DAEMON_CRON_SETUP = '*/5 * * * *';

export const REFS_HEADS_PREFIX = "refs/heads/";

export const LUMP_BRANCH_PREFIX = "lump/";
export const LUMP_COMMIT_PREFIX = "LUMP: ";

/** Lock-holder label for daemon discovery scans (not a real lump name). */
export const DISCOVERY_SCAN_LOCK_HOLDER = '__discovery__';

/** Timeout for discovery/preflight git (`ls-remote`, fetch/switch/reset). */
export const DISCOVERY_GIT_TIMEOUT_MS = 300_000;

/** Timeout for dedicated-daemon `refreshCommand` after scan-branch checkout. */
export const REFRESH_COMMAND_TIMEOUT_MS = 900_000;

/** The supervisor's pass period: keep the orchestrator alive, clean leftovers, check the drain. */
export const SUPERVISOR_PASS_INTERVAL_MS = 30_000;
/** How often the supervisor runs `logRetention` (worker.log rotation, transcripts, history, queues' done/): not every pass. */
export const WORKER_RETENTION_INTERVAL_MS = 60 * 60 * 1000;

/** Minimum git for a worker (decision 1a): `git worktree add --lock --reason` needs 2.33. */
export const MINIMUM_GIT_VERSION = '2.33.0';

/** First wait before the supervisor relaunches a crashed orchestrator; doubles up to the max. */
export const ORCHESTRATOR_RESTART_BACKOFF_MS = 5_000;
export const ORCHESTRATOR_RESTART_BACKOFF_MAX_MS = 5 * 60_000;

/** An orchestrator up this long was healthy: the next crash waits the first backoff again. */
export const ORCHESTRATOR_HEALTHY_AFTER_MS = 10 * 60_000;

/** Every wait on a long-lived worker process after SIGTERM, then SIGKILL (decision 1a). */
export const WORKER_PROCESS_EXIT_WAIT_MS = 30_000;

/** `stop --force`: how long a worker executor gets after SIGTERM before SIGKILL. */
export const EXECUTOR_FORCE_STOP_WAIT_MS = 30_000;

/** How long `startWorker` waits for a supervisor lock holder after a launch. */
export const WORKER_START_LOCK_WAIT_MS = 10_000;

/** The orchestrator's tick period (decision 3): `ls-remote`, groups, due crons. */
export const ORCHESTRATOR_TICK_INTERVAL_MS = 30_000;

/** How long the planner waits for one branch discovery child before its lines are not ready (decision 4b). */
export const PASS_TWO_READY_DELAY_MS = 60_000;

/** How long graceful `stop --all` waits for lump daemons to drain. */
export const STOP_ALL_DRAIN_TIMEOUT_MS = 15 * 60 * 1000;

/** How long idle `stop` waits for SIGTERM to reap one daemon. */
export const DAEMON_IDLE_STOP_WAIT_MS = 5000;

/** How long `stop --force` waits after tree-kill for one daemon to exit. */
export const DAEMON_FORCE_STOP_WAIT_MS = 5000;
