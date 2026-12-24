// What is measured: the files, the rows, the libraries and the edits.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const OURS = "oneyaml";

// Fetched when the benchmark runs, not stored here. `value` is the SHA-256 of
// JSON.stringify of what the file reads as.
export const REAL_FILES = {
  "compose-wordpress": {
    repository: "docker/awesome-compose",
    revision: "30f4b7f6a6c3b0c0ecf4d4efb0de203c48d11562",
    path: "wordpress-mysql/compose.yaml",
    sha256: "1a7d44cefdb903ae9dbaa785342fbe99a7f08e5b31be99cb9145695defe3938d",
    value: "ab624d58b86d8146aaa9e88afb9e0b8e05fede4fecb41b191497099e31c9dd0e",
  },
  "gha-workflow": {
    repository: "actions/checkout",
    revision: "f548e57e544e1ff5a4c46bf1e1b8685f8e4a348a",
    path: ".github/workflows/test.yml",
    sha256: "cc1cbdd36bae909c4f30f529505c860365156c3a9606b179729549631fc7d593",
    value: "ee8b946a5e2da455e888c0af429c86af2a958630bc01ed5b05ade96ccf646bdd",
  },
  "helm-ingress-nginx": {
    repository: "kubernetes/ingress-nginx",
    revision: "dbb11b92ddb77bee9c35e462479129354c84f939",
    path: "charts/ingress-nginx/values.yaml",
    sha256: "0d8eac2d4e5cc2ffa225debea7b1feb1fb372520c5b046e21f6177919d54e622",
    value: "00ff13d6999643f347bcb0860018d129716a6446de153fba3d2d4eba7f343aa3",
  },
};

// Generated files, and the least number of bytes each is to have.
export const RECORD_FILES = {
  "records-4k": 4 * 1024,
  "records-64k": 64 * 1024,
  "records-1m": 1024 * 1024,
};

const LOADED = [...Object.keys(REAL_FILES), "records-1m"];

export const ROWS = [
  ...["load", "dump"].flatMap((task) => LOADED.map((file) => ({ task, file }))),
  ...Object.keys(RECORD_FILES).map((file) => ({ task: "edit", file })),
].map((row) => ({ ...row, name: `${row.task} ${row.file}` }));

/** The libraries of a task on a runtime, ours first. */
export function libraries(task, runtime) {
  if (task === "edit") return [OURS, "yaml 2"];
  const all = [OURS, "js-yaml 4", "js-yaml 5", "yaml 2"];
  return runtime === "bun" ? [...all, "Bun.YAML"] : all;
}

function record(i) {
  const pad = String(i + 1).padStart(5, "0");
  return {
    id: i + 1,
    name: `service-${pad}`,
    enabled: i % 3 !== 0,
    replicas: 1 + (i % 5),
    weight: (i % 7) + 0.25,
    owner: i % 4 === 0 ? null : `team-${i % 9}`,
    version: `${1 + (i % 3)}.${i % 10}`,
    description: `Handles queue ${i % 100} for the billing service`,
    ports: [8000 + (i % 100), 9000 + (i % 100)],
    limits: { cpu: `${250 * (1 + (i % 8))}m`, memory: 128 * (1 + (i % 6)) },
  };
}

function write(r) {
  return `  - id: ${r.id}
    name: ${r.name}
    enabled: ${r.enabled}
    replicas: ${r.replicas}
    weight: ${r.weight}
    owner: ${r.owner}
    version: "${r.version}"
    description: ${r.description}
    ports:
      - ${r.ports[0]}
      - ${r.ports[1]}
    limits:
      cpu: ${r.limits.cpu}
      memory: ${r.limits.memory}
`;
}

/** The value changes of the edit rows, by path, for a file of `count` records. */
export function changes(count) {
  const middle = Math.floor(count / 2);
  const last = count - 1;
  return [
    [["records", 0, "replicas"], 9],
    [["records", middle, "name"], "renamed-service"],
    [["records", middle, "weight"], 42.5],
    [["records", last, "ports", 1], 9999],
    [["records", last, "limits", "memory"], 4096],
  ];
}

/** A records file of at least `bytes`, and the same file with the changes made. */
export function records(bytes) {
  const list = [];
  const parts = ["records:\n"];
  for (let size = parts[0].length; size < bytes; size += parts.at(-1).length) {
    const next = record(list.length);
    list.push(next);
    parts.push(write(next));
  }
  const text = parts.join("");
  const value = { records: list };
  const edited = structuredClone(value);
  for (const [path, to] of changes(list.length)) {
    const holder = path.slice(0, -1).reduce((node, key) => node[key], edited);
    holder[path.at(-1)] = to;
  }
  const editedText = `records:\n${edited.records.map(write).join("")}`;
  return { text, value, edited, editedText, changes: changes(list.length) };
}

/** The version of every library, checked against the pinned ones. */
export function versions(runtime) {
  const here = import.meta.dirname;
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const found = { [OURS]: json(join(here, "..", "package.json")).version };
  const pinned = json(join(here, "package.json")).dependencies;
  const names = { "js-yaml-4": "js-yaml 4", "js-yaml-5": "js-yaml 5", yaml: "yaml 2" };
  for (const [alias, name] of Object.entries(names)) {
    const { version } = json(join(here, "node_modules", alias, "package.json"));
    if (pinned[alias] !== version && !pinned[alias].endsWith(`@${version}`)) {
      throw new Error(`${alias} ${version} is installed, ${pinned[alias]} is pinned`);
    }
    found[name] = version;
  }
  if (runtime === "bun") found["Bun.YAML"] = process.versions.bun;
  return found;
}

/** `list` in a random order other than `previous`. */
export function shuffled(list, previous) {
  const order = [...list];
  do {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
  } while (order.length > 1 && previous && order.join() === previous.join());
  return order;
}
