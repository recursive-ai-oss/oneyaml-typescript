# Performance

How fast oneyaml loads, dumps and edits YAML next to js-yaml, yaml and `Bun.YAML`,
how much [memory](#memory) it takes to do so, and where it is weakest. We wrote
oneyaml, and we chose the files and the tasks.

<!-- generated:speed-status -->
**Interim figures:** 2 of 3 runs on Node, 2 of 3 runs on Bun. They will change.

Measured on 2026-12-24, with oneyaml at revision [`11a69ae`](https://github.com/recursive-ai-oss/oneyaml-typescript/tree/11a69aecc89acdfeea4cd8d48bb758158b16f04c).
<!-- end generated -->

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="img/speed-dark.svg">
  <img alt="Bar chart: for each steady row of the tables below, how many times as long the fastest other library takes as oneyaml." src="img/speed-light.svg">
</picture>

Every speed figure is the other library's time divided by oneyaml's: 2.00 means that it
takes twice as long, and below 1.00 oneyaml is the slower one. We call a row level
when the figure is within 5% of 1.00. For speed the page has ratios and no times,
because times change with the machine. The memory figures point the other way:
there, above 1.00 oneyaml uses more.

## Where oneyaml is weakest

<!-- generated:speed-weakest -->
- **Node:** the weakest steady row is `load helm-ingress-nginx`. There js-yaml 5 takes 1.43 (1.38–1.47) times as long as oneyaml. oneyaml was faster in 30 of 30 rounds. In no row, steady or not, is oneyaml the slower one by the median.
- **Bun:** the weakest steady row is `load compose-wordpress`. There Bun.YAML takes 1.02 (1.00–1.05) times as long as oneyaml, which is level in practice. oneyaml was faster in 20 of 26 rounds. In no row, steady or not, is oneyaml the slower one by the median.
<!-- end generated -->

## Where oneyaml uses more memory

These are the rows of the [memory tables](#memory) in which oneyaml takes more
than the lowest of the other libraries, to do a task on a file of 1 MB:

<!-- generated:memory-more -->
- **Node:** oneyaml uses more in 1 of 3 rows:
  - `dump records-1m`: 21.6 MB, 1.10 times the 19.6 MB of js-yaml 4
- **Bun:** oneyaml uses more in 2 of 3 rows:
  - `load records-1m`: 32.7 MB, 1.51 times the 21.6 MB of Bun.YAML
  - `dump records-1m`: 27.2 MB, 6.45 times the 4.2 MB of Bun.YAML
<!-- end generated -->

## Results

A row is a task and a file.

- **`load`** reads text into values, **`dump`** writes values as text, and
  **`edit`** changes five values by path, timed from the old text to the new.
- **Real files:** `compose-wordpress` is a small Docker Compose file,
  `gha-workflow` a GitHub Actions workflow, and `helm-ingress-nginx` the large
  values file of a Helm chart.
- **Generated files:** `records-4k`, `records-64k` and `records-1m` are lists of
  similar records, of about 4 KB, 64 KB and 1 MB.

Each cell has the median over all rounds, and in brackets the range that the middle
half of them fall in. "Rounds won" counts the rounds in which oneyaml was faster
than the fastest other library of the row.

### Node

<!-- generated:speed-node -->
| Row                       | js-yaml 4        | js-yaml 5        | yaml 2              | Rounds won |
| ------------------------- | ---------------- | ---------------- | ------------------- | ---------- |
| `load compose-wordpress`  | 2.17 (2.13–2.23) | 1.80 (1.77–1.86) | 20.23 (19.70–20.56) | 32 of 32   |
| `load gha-workflow`       | 2.30 (2.26–2.37) | 1.75 (1.72–1.80) | 20.94 (20.03–21.66) | 30 of 30   |
| `load helm-ingress-nginx` | 1.76 (1.73–1.79) | 1.43 (1.38–1.47) | 22.36 (21.39–23.10) | 30 of 30   |
| `dump compose-wordpress`  | 4.17 (4.06–4.23) | 6.01 (5.97–6.08) | 16.21 (15.96–16.44) | 30 of 30   |
| `dump gha-workflow`       | 4.77 (4.65–4.81) | 6.12 (5.95–6.25) | 17.59 (17.14–17.85) | 30 of 30   |
| `dump helm-ingress-nginx` | 5.79 (5.62–5.99) | 7.97 (7.76–8.13) | 24.27 (23.85–24.90) | 30 of 30   |
| `edit records-4k`         | –                | –                | 26.78 (26.21–27.85) | 30 of 30   |
| `edit records-1m`         | –                | –                | 48.00 (45.75–49.02) | 30 of 30   |

Rounds won over all rows, those left out below included: 242 of 242 against js-yaml 4, 242 of 242 against js-yaml 5, 332 of 332 against yaml 2.
<!-- end generated -->

### Bun

<!-- generated:speed-bun -->
| Row                       | js-yaml 4        | js-yaml 5           | yaml 2              | Bun.YAML         | Rounds won |
| ------------------------- | ---------------- | ------------------- | ------------------- | ---------------- | ---------- |
| `load compose-wordpress`  | 1.76 (1.62–1.86) | 1.84 (1.78–1.86)    | 13.89 (11.87–15.43) | 1.02 (1.00–1.05) | 20 of 26   |
| `load gha-workflow`       | 2.16 (2.07–2.24) | 2.20 (2.18–2.23)    | 19.28 (18.79–19.77) | 1.22 (1.19–1.25) | 26 of 26   |
| `load helm-ingress-nginx` | 1.98 (1.92–2.04) | 1.96 (1.90–2.05)    | 22.74 (22.28–23.74) | 1.16 (1.13–1.20) | 26 of 26   |
| `load records-1m`         | 2.78 (2.74–2.87) | 3.04 (2.93–3.09)    | 32.35 (28.60–35.31) | 1.40 (1.37–1.44) | 26 of 26   |
| `dump compose-wordpress`  | 4.22 (4.16–4.51) | 9.31 (9.05–9.77)    | 19.98 (18.66–21.12) | 2.48 (2.42–2.58) | 25 of 25   |
| `dump gha-workflow`       | 5.64 (5.58–5.73) | 11.22 (11.09–11.28) | 27.19 (26.39–27.57) | 3.22 (3.18–3.27) | 25 of 25   |
| `dump helm-ingress-nginx` | 5.17 (4.87–5.31) | 10.70 (10.23–10.87) | 28.15 (26.53–29.19) | 2.70 (2.66–2.73) | 25 of 25   |
| `edit records-4k`         | –                | –                   | 23.43 (22.60–23.86) | –                | 24 of 24   |
| `edit records-1m`         | –                | –                   | 48.58 (47.17–49.96) | –                | 24 of 24   |

Rounds won over all rows, those left out below included: 203 of 203 against js-yaml 4, 203 of 203 against js-yaml 5, 275 of 275 against yaml 2, 197 of 203 against Bun.YAML.
<!-- end generated -->

Of the other libraries, only yaml can edit a file by path and keep its comments, so
the `edit` rows compare with it alone. It does more there than oneyaml: it builds a
node for every value, which you can then work with.

### Rows left out

A row gives no figure when its rounds disagree too much: when the middle half of
them is wider than 10% of the median, against the fastest other library. For those
rows there is only the number of rounds in which oneyaml was faster:

<!-- generated:speed-left-out -->
| Runtime | Row                | Why                                        | js-yaml 4 | js-yaml 5 | yaml 2   | Bun.YAML |
| ------- | ------------------ | ------------------------------------------ | --------- | --------- | -------- | -------- |
| Node    | `load records-1m`  | spread 16.3% against js-yaml 5, over 10.0% | 30 of 30  | 30 of 30  | 30 of 30 | –        |
| Node    | `dump records-1m`  | spread 25.3% against js-yaml 4, over 10.0% | 30 of 30  | 30 of 30  | 30 of 30 | –        |
| Node    | `edit records-64k` | spread 12.3% against yaml 2, over 10.0%    | –         | –         | 30 of 30 | –        |
| Bun     | `dump records-1m`  | spread 13.0% against Bun.YAML, over 10.0%  | 24 of 24  | 24 of 24  | 24 of 24 | 24 of 24 |
| Bun     | `edit records-64k` | spread 13.6% against yaml 2, over 10.0%    | –         | –         | 24 of 24 | –        |
<!-- end generated -->

### Failures

<!-- generated:speed-failures -->
No library failed a check, no timing failed, and no run broke.
<!-- end generated -->

## Memory

The figure is the peak resident memory of a process that does the task once
(`VmHWM` in `/proc/self/status`, on Linux), less that of a process of the same
runtime that has loaded the library and the input but has not done the task. So it
is what the task adds: the result, whatever was allocated on the way, and the code
that a library or its runtime only loads or compiles during the task. The input is
the text for `load`, the value for `dump`, and the text with the changes for
`edit`. The result is still held when the peak is read, and 1 MB is 1,048,576
bytes.

Only `records-1m` was measured. Each library did each task 7 times, each time in a
new process, in changing order. A cell has the median in MB, and in brackets the
lowest and the highest. The last column is oneyaml's median divided by the lowest
median of another library: **above 1.00, oneyaml uses more**, the other way round
from the speed tables.

The runs of one library can differ by much more than 10%. On Bun this goes with
its compiler, which works on other threads while the task runs: with
`BUN_JSC_useConcurrentJIT=0` the runs of oneyaml to load and to dump are close
together, and lower. The tables are of runs with the default settings.

### Node

<!-- generated:memory-node -->
| Row               | oneyaml          | js-yaml 4        | js-yaml 5        | yaml 2              | oneyaml / lowest other |
| ----------------- | ---------------- | ---------------- | ---------------- | ------------------- | ---------------------- |
| `load records-1m` | 20.8 (18.7–20.9) | 21.5 (20.1–23.9) | 48.4 (46.0–50.0) | 135.6 (129.3–138.9) | 0.97                   |
| `dump records-1m` | 21.6 (19.6–22.1) | 19.6 (19.1–20.2) | 54.7 (46.9–56.6) | 58.3 (52.5–58.7)    | 1.10                   |
| `edit records-1m` | 20.7 (20.1–21.0) | –                | –                | 147.6 (144.6–150.1) | 0.14                   |
<!-- end generated -->

### Bun

<!-- generated:memory-bun -->
| Row               | oneyaml          | js-yaml 4        | js-yaml 5        | yaml 2              | Bun.YAML         | oneyaml / lowest other |
| ----------------- | ---------------- | ---------------- | ---------------- | ------------------- | ---------------- | ---------------------- |
| `load records-1m` | 32.7 (24.1–37.4) | 33.5 (24.5–35.3) | 45.5 (37.7–50.3) | 102.3 (95.4–110.2)  | 21.6 (21.3–22.4) | 1.51                   |
| `dump records-1m` | 27.2 (23.8–28.6) | 36.5 (30.8–39.1) | 46.8 (41.3–50.0) | 66.7 (59.0–69.5)    | 4.2 (3.6–4.5)    | 6.45                   |
| `edit records-1m` | 38.6 (37.0–39.6) | –                | –                | 131.2 (125.9–136.0) | –                | 0.29                   |
<!-- end generated -->

<!-- generated:memory-runs -->
| Results                                               | Runtime      | oneyaml revision                                                                                                  | CPU                                   | Cores | Date (UTC) |
| ----------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ----- | ---------- |
| [memory-node.json](../bench/results/memory-node.json) | Node 26.15.1 | [`ddaa60d`](https://github.com/recursive-ai-oss/oneyaml-typescript/tree/ddaa60de12f0489ce759041664a311e96262f88a) | AMD Ryzen 9 7950X3D 16-Core Processor | 32    | 2026-12-24 |
| [memory-bun.json](../bench/results/memory-bun.json)   | Bun 1.5.0    | [`ddaa60d`](https://github.com/recursive-ai-oss/oneyaml-typescript/tree/ddaa60de12f0489ce759041664a311e96262f88a) | AMD Ryzen 9 7950X3D 16-Core Processor | 32    | 2026-12-24 |
<!-- end generated -->

These were not measured on GitHub's runners. The result files have every run.

## What this doesn't tell you

- **Memory of other files and tasks.** Only the three tasks above on one generated
  file were measured, and not how much a program holds on to afterwards.
- **Start-up time** was not measured. Every library runs for two seconds
  before its time counts, so a program that reads one small file and ends can see
  something else.
- **Other files, options and machines** can give other results. Every library ran
  with its default options, except that `Bun.YAML.stringify` got an indent of 2,
  because without one it writes everything on one line.
- **The drop-in modules** for js-yaml 4 and yaml 2 were not measured. These are the
  figures of the main API.

## How speed was measured

The runs are on GitHub's hosted `ubuntu-latest` runners. The rules ask for three on
each runtime, at different times, and add up their rounds. In each round, every
library of a row runs once, in a process of its own on one core, in changing order,
and only times of the same round are compared. Before that, each library has to
show that it gives the right result. The [rules](../bench/README.md#rules) were
fixed before the first run, and the result file of every run is published, whatever
it says.

<!-- generated:speed-machines -->
Libraries: js-yaml 4.3.2, js-yaml 5.6.1, yaml 2.9.1, and the `Bun.YAML` of the Bun version below.

| Results                                                         | Runtime      | CPU                             | Runner image           | Started (UTC)    | Rounds |
| --------------------------------------------------------------- | ------------ | ------------------------------- | ---------------------- | ---------------- | ------ |
| [bun-51530534702.json](../bench/results/bun-51530534702.json)   | Bun 1.5.0    | AMD EPYC 7763 64-Core Processor | ubuntu26 20261214.36.1 | 2026-12-24 06:52 | 136    |
| [bun-51549341028.json](../bench/results/bun-51549341028.json)   | Bun 1.5.0    | AMD EPYC 9V74 80-Core Processor | ubuntu26 20261214.36.1 | 2026-12-24 08:50 | 139    |
| [node-51530534702.json](../bench/results/node-51530534702.json) | Node 26.15.1 | AMD EPYC 9V45 96-Core Processor | ubuntu26 20261214.36.1 | 2026-12-24 06:52 | 166    |
| [node-51549341028.json](../bench/results/node-51549341028.json) | Node 26.15.1 | AMD EPYC 9V45 96-Core Processor | ubuntu26 20261214.36.1 | 2026-12-24 08:50 | 166    |
<!-- end generated -->

## Run it yourself

On Linux, with Node or Bun, from a checkout of the repository:

```sh
npm ci && npm run build
npm ci --prefix bench
node bench/run.mjs --out bench/.cache/mine/node.json   # 26 minutes
bun bench/run.mjs --out bench/.cache/mine/bun.json     # 26 minutes
node bench/summary.mjs bench/.cache/mine
```

In a fork, you can start the workflow `benchmark` by hand instead, which is how our
runs were made. [Running it](../bench/README.md#running-it) has the details.

Memory takes a few minutes. These two commands write `bench/results/memory-node.json`
and `memory-bun.json` and print the figures, and `node bench/chart.mjs` puts them
on this page:

```sh
node bench/memory.mjs
bun bench/memory.mjs
```
