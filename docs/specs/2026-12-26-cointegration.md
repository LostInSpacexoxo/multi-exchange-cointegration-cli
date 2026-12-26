# Cointegration CLI v0.1.0

## Goal
Deliver a strict ESM library and CLI to evaluate log-price spreads across ten venues and safely plan and submit two limit orders.

## Decisions
Use completed hourly candles, a fixed regression direction, residual ADF with selectable lag, approximate residual critical values, AR(1) half-life, rolling signals and optional chronological holdout. Bound scans and disclose multiple comparisons. Use the installed SDKs for all venue traffic. Default to dry-run and require explicit consent and environment credentials for private calls. Atomically reserve both orders in a durable local journal before dispatch and fail closed on uncertainty.

## Acceptance criteria
Reject bad samples and unsafe orders. Isolate venue failures. Report statistical limitations and execution imbalances. Enforce per-order, hourly, UTC day and concurrent caps. Restrict cancellation to credential-bound owned orders. Preserve SDK attribution and disclose Hyperliquid fees. Ship a typed package with table, JSON and safe CSV output.

## Test plan
Use deterministic synthetic series, loopback HTTP fixtures for all SDKs including signed requests, safety and CLI tests, strict compilation, lint and isolated tarball verification. Check the live test gate and provide a separate opt-in public smoke test.

## Execution detail
Trade spot inventory except for Hyperliquid native perpetuals. Use an additional `status-owned` command to refresh known orders through SDKs because several cancellation responses only acknowledge the request. Count unconfirmed cancellations against the open cap. Never resubmit the same pair on the same candle. Test partial and asynchronous responses with local fixtures.
