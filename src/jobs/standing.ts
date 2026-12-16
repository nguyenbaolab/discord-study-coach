// Insert the day's fixed tasks once. A second cron tick must not add another row.
import { claimJob, releaseJob } from "../db/job-runs";
import { createTask, findTaskByTitleAndDue } from "../db/tasks";
import { standingTasksFor } from "../logic/standing";
import type { Runtime } from "./runtime";

export async function ensureStandingTasks(runtime: Runtime, localDate: string): Promise<void> {
  const { env, now } = runtime;
  for (const spec of standingTasksFor(localDate)) {
    if (await findTaskByTitleAndDue(env.DB, spec.title, localDate)) continue;
    const key = `standing:${localDate}:${spec.slug}`;
    if (!(await claimJob(env.DB, key, now))) continue;
    try {
      if (!(await findTaskByTitleAndDue(env.DB, spec.title, localDate))) {
        await createTask(env.DB, { title: spec.title, dueDate: localDate }, now);
      }
    } catch (error) {
      await releaseJob(env.DB, key);
      throw error;
    }
  }
}
