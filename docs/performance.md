# Performance

How fast oneyaml loads, dumps and edits YAML next to js-yaml, yaml and `Bun.YAML`,
how much [memory](#memory) it takes to do so, and where it is weakest. We wrote
oneyaml, and we chose the files and the tasks.

<!-- generated:speed-status -->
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
- **Node:** the weakest steady row is `load helm-ingress-nginx`. There js-yaml 5 takes 1.37 (1.34–1.44) times as long as oneyaml. oneyaml was faster in 45 of 45 rounds. In no row, steady or not, is oneyaml the slower one by the median.
- **Bun:** the weakest steady row is `load compose-wordpress`. There Bun.YAML takes 1.04 (1.01–1.06) times as long as oneyaml, which is level in practice. oneyaml was faster in 33 of 39 rounds. In no row, steady or not, is oneyaml the slower one by the median.
<!-- end generated -->

## Where oneyaml uses more memory

These are the rows of the [memory tables](#memory) in which oneyaml takes more
than the lowest of the other libraries, to do a task on a file of 1 MB:

<!-- generated:memory-more -->
- **Node:** oneyaml uses more in 1 of 3 rows:
  - `dump records-1m`: 20.9 MB, 1.03 times the 20.3 MB of js-yaml 4, which is level in practice
- **Bun:** oneyaml uses more in 2 of 3 rows:
  - `load records-1m`: 28.9 MB, 1.35 times the 21.4 MB of Bun.YAML
  - `dump records-1m`: 26.0 MB, 6.22 times the 4.2 MB of Bun.YAML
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
| `load helm-ingress-nginx` | 1.73 (1.43–1.77) | 1.37 (1.34–1.44) | 21.34 (16.70–22.70) | 45 of 45   |
| `dump compose-wordpress`  | 4.21 (4.10–4.27) | 6.06 (5.99–6.17) | 15.96 (15.08–16.36) | 45 of 45   |
| `dump gha-workflow`       | 4.81 (4.73–5.11) | 6.24 (6.03–6.36) | 17.38 (17.00–17.70) | 45 of 45   |

Rounds won over all rows, those left out below included: 361 of 361 against js-yaml 4, 361 of 361 against js-yaml 5, 493 of 493 against yaml 2.
<!-- end generated -->

### Bun

<!-- generated:speed-bun -->
| Row                       | js-yaml 4        | js-yaml 5           | yaml 2              | Bun.YAML         | Rounds won |
| ------------------------- | ---------------- | ------------------- | ------------------- | ---------------- | ---------- |
| `load compose-wordpress`  | 1.82 (1.69–1.86) | 1.86 (1.81–1.97)    | 15.04 (12.26–15.62) | 1.04 (1.01–1.06) | 33 of 39   |
| `load gha-workflow`       | 2.14 (2.07–2.19) | 2.22 (2.20–2.27)    | 19.42 (18.81–19.87) | 1.23 (1.20–1.25) | 39 of 39   |
| `load helm-ingress-nginx` | 2.01 (1.96–2.10) | 2.04 (1.92–2.16)    | 23.06 (22.41–23.82) | 1.15 (1.12–1.18) | 39 of 39   |
| `dump compose-wordpress`  | 4.22 (4.10–4.46) | 9.15 (8.77–9.55)    | 19.09 (18.36–20.42) | 2.42 (2.29–2.52) | 38 of 38   |
| `dump gha-workflow`       | 5.65 (5.58–5.74) | 11.09 (10.79–11.25) | 27.07 (26.20–27.47) | 3.18 (2.97–3.24) | 37 of 37   |
| `dump helm-ingress-nginx` | 5.18 (4.99–5.24) | 10.36 (10.20–10.77) | 27.10 (26.53–29.15) | 2.66 (2.58–2.71) | 37 of 37   |
| `edit records-4k`         | –                | –                   | 23.20 (22.49–23.86) | –                | 36 of 36   |

Rounds won over all rows, those left out below included: 304 of 304 against js-yaml 4, 304 of 304 against js-yaml 5, 412 of 412 against yaml 2, 297 of 304 against Bun.YAML.
<!-- end generated -->

Of the other libraries, only yaml can edit a file by path and keep its comments, so
the `edit` rows compare with it alone. It does more there than oneyaml: it builds a
node for every value, which you can then work with.

### Rows left out

A row gives no figure when its rounds disagree too much: when the middle half of
them is wider than 10% of the median, against the fastest other library. For those
rows there is only the number of rounds in which oneyaml was faster:

<!-- generated:speed-left-out -->
| Runtime | Row                       | Why                                        | js-yaml 4 | js-yaml 5 | yaml 2   | Bun.YAML |
| ------- | ------------------------- | ------------------------------------------ | --------- | --------- | -------- | -------- |
| Node    | `load compose-wordpress`  | spread 16.1% against js-yaml 5, over 10.0% | 47 of 47  | 47 of 47  | 47 of 47 | –        |
| Node    | `load gha-workflow`       | spread 11.9% against js-yaml 5, over 10.0% | 45 of 45  | 45 of 45  | 45 of 45 | –        |
| Node    | `load records-1m`         | spread 31.2% against js-yaml 5, over 10.0% | 45 of 45  | 45 of 45  | 45 of 45 | –        |
| Node    | `dump helm-ingress-nginx` | spread 13.3% against js-yaml 4, over 10.0% | 45 of 45  | 45 of 45  | 45 of 45 | –        |
| Node    | `dump records-1m`         | spread 28.2% against js-yaml 4, over 10.0% | 44 of 44  | 44 of 44  | 44 of 44 | –        |
| Node    | `edit records-4k`         | spread 21.5% against yaml 2, over 10.0%    | –         | –         | 44 of 44 | –        |
| Node    | `edit records-64k`        | spread 25.9% against yaml 2, over 10.0%    | –         | –         | 44 of 44 | –        |
| Node    | `edit records-1m`         | spread 33.1% against yaml 2, over 10.0%    | –         | –         | 44 of 44 | –        |
| Bun     | `load records-1m`         | spread 13.2% against Bun.YAML, over 10.0%  | 39 of 39  | 39 of 39  | 39 of 39 | 38 of 39 |
| Bun     | `dump records-1m`         | spread 24.6% against Bun.YAML, over 10.0%  | 36 of 36  | 36 of 36  | 36 of 36 | 36 of 36 |
| Bun     | `edit records-64k`        | spread 10.7% against yaml 2, over 10.0%    | –         | –         | 36 of 36 | –        |
| Bun     | `edit records-1m`         | spread 16.9% against yaml 2, over 10.0%    | –         | –         | 36 of 36 | –        |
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
| `load records-1m` | 20.5 (18.4–23.6) | 21.9 (21.4–22.5) | 49.0 (46.3–54.7) | 136.9 (131.3–146.4) | 0.94                   |
| `dump records-1m` | 20.9 (20.5–21.9) | 20.3 (19.0–22.1) | 55.8 (53.8–57.0) | 56.4 (52.7–67.6)    | 1.03                   |
| `edit records-1m` | 20.9 (19.3–23.2) | –                | –                | 148.7 (142.8–158.1) | 0.14                   |
<!-- end generated -->

### Bun

<!-- generated:memory-bun -->
| Row               | oneyaml          | js-yaml 4        | js-yaml 5        | yaml 2              | Bun.YAML         | oneyaml / lowest other |
| ----------------- | ---------------- | ---------------- | ---------------- | ------------------- | ---------------- | ---------------------- |
| `load records-1m` | 28.9 (22.3–36.6) | 27.1 (25.5–35.0) | 46.2 (38.2–49.9) | 105.9 (97.6–109.2)  | 21.4 (21.2–21.7) | 1.35                   |
| `dump records-1m` | 26.0 (23.6–27.1) | 34.4 (31.1–37.7) | 43.1 (39.4–50.4) | 62.5 (58.7–65.7)    | 4.2 (3.9–4.3)    | 6.22                   |
| `edit records-1m` | 38.0 (33.0–40.7) | –                | –                | 130.7 (121.7–152.1) | –                | 0.29                   |
<!-- end generated -->

<!-- generated:memory-runs -->
| Results                                               | Runtime      | oneyaml revision                                                                                                           | CPU                                   | Cores | Date (UTC) |
| ----------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ----- | ---------- |
| [memory-node.json](../bench/results/memory-node.json) | Node 26.15.1 | revision [`e73d17f`](https://github.com/recursive-ai-oss/oneyaml-typescript/tree/e73d17f78d39349d5b8b2b902878f6e9976eee05) | AMD Ryzen 9 7950X3D 16-Core Processor | 32    | 2026-12-24 |
| [memory-bun.json](../bench/results/memory-bun.json)   | Bun 1.5.0    | revision [`e73d17f`](https://github.com/recursive-ai-oss/oneyaml-typescript/tree/e73d17f78d39349d5b8b2b902878f6e9976eee05) | AMD Ryzen 9 7950X3D 16-Core Processor | 32    | 2026-12-24 |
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

| Results                                                         | Runtime      | CPU                                           | Runner image           | Started (UTC)    | Rounds |
| --------------------------------------------------------------- | ------------ | --------------------------------------------- | ---------------------- | ---------------- | ------ |
| [bun-51530534702.json](../bench/results/bun-51530534702.json)   | Bun 1.5.0    | AMD EPYC 7763 64-Core Processor               | ubuntu26 20261214.36.1 | 2026-12-24 06:52 | 136    |
| [bun-51549341028.json](../bench/results/bun-51549341028.json)   | Bun 1.5.0    | AMD EPYC 9V74 80-Core Processor               | ubuntu26 20261214.36.1 | 2026-12-24 08:50 | 139    |
| [bun-51563097384.json](../bench/results/bun-51563097384.json)   | Bun 1.5.0    | Intel(R) Xeon(R) Platinum 8370C CPU @ 2.80GHz | ubuntu26 20261214.36.1 | 2026-12-24 10:13 | 137    |
| [node-51530534702.json](../bench/results/node-51530534702.json) | Node 26.15.1 | AMD EPYC 9V45 96-Core Processor               | ubuntu26 20261214.36.1 | 2026-12-24 06:52 | 166    |
| [node-51549341028.json](../bench/results/node-51549341028.json) | Node 26.15.1 | AMD EPYC 9V45 96-Core Processor               | ubuntu26 20261214.36.1 | 2026-12-24 08:50 | 166    |
| [node-51563097384.json](../bench/results/node-51563097384.json) | Node 26.15.1 | INTEL(R) XEON(R) PLATINUM 8573C               | ubuntu26 20261214.36.1 | 2026-12-24 10:13 | 161    |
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
