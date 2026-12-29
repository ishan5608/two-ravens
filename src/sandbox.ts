export const IMAGE = process.env.TWO_RAVENS_IMAGE ?? "python:3.11-slim";

/** No network, no secrets, no writable disk, no privileges. */
export const isolation = [
  "--network", "none", "--read-only", "--tmpfs", "/tmp:size=64m",
  "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "65534:65534",
  "--pids-limit", "64", "--memory", "512m", "--memory-swap", "512m", "--cpus", "1",
];
