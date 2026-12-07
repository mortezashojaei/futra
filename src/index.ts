/**
 * Futra: fork live Solana markets into an in-process SVM and run the original programs.
 *
 * - `Fork`: mainnet state + LiteSVM, with provenance, sandboxing and snapshots.
 * - `JupiterPerps`, `World`: protocol adapters that act through each program's real instructions.
 * - `runScenario`, `runBacktest`: declarative scenarios and strategy backtests on top of them.
 */

export { barsFromBinance, barsFromCsv, type SyntheticPathOptions, syntheticPath } from './backtest/data.js';
export {
  type BacktestOptions,
  type BacktestResult,
  type Bar,
  runBacktest,
  type Strategy,
  type StrategyContext,
  type TradeEvent,
} from './backtest/engine.js';
export { type AddressLike, isAddress, toPublicKey } from './core/address.js';
export { fromBaseUnits, toBaseUnits } from './core/amount.js';
export {
  AccountNotFoundError,
  FutraError,
  type ProgramError,
  TransactionFailedError,
  UnsupportedError,
} from './core/errors.js';
export { type Account, Fork, type ForkOptions } from './core/fork.js';
export type { Impersonation, Provenance, SyntheticReason, SyntheticWrite } from './core/provenance.js';
export { PUBLIC_MAINNET_RPC, redactRpcUrl } from './core/rpc.js';
export {
  decodeSnapshot,
  encodeSnapshot,
  readSnapshot,
  SNAPSHOT_VERSION,
  type Snapshot,
  type SnapshotAccount,
  writeSnapshot,
} from './core/snapshot.js';
export type { FailedTransaction, SendOptions, SuccessfulTransaction, TransactionResult } from './core/transaction.js';
export * from './protocols/jupiter-perps/index.js';
export * from './protocols/world/index.js';
export {
  ExpectationFailed,
  type RunOptions,
  runScenario,
  type ScenarioReport,
  type StepReport,
} from './scenario/runner.js';
export {
  applyChange,
  type PerpsScenario,
  type PerpsStep,
  parseDuration,
  parseScenario,
  type Scenario,
  type ScenarioInput,
  ScenarioValidationError,
  scenarioJsonSchema,
  type WorldScenario,
  type WorldStep,
} from './scenario/schema.js';
