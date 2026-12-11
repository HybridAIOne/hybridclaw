# IPC validator mutation experiment

From the repository root with the usual test dependencies installed, run

```sh
npm --prefix scripts/ipc-mutation ci --ignore-scripts
scripts/ipc-mutation/node_modules/.bin/stryker run scripts/ipc-mutation/stryker.conf.json
```

Stryker first runs the selected Vitest suites on the original code. It then
changes one expression at a time in a temporary copy of the gateway validator
and repeats the suites. The console summary names surviving mutations.
The GitHub workflow retains the detailed JSON report as an artifact.
