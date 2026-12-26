import { defineConfig } from "vitest/config";

// The slow tests of following changes. They measure times, so one file runs at
// a time.
export default defineConfig({
  test: {
    include: ["test/slow/**/*.slow.ts"],
    fileParallelism: false,
    // The measured times belong in the log of the job.
    disableConsoleIntercept: true,
  },
});
