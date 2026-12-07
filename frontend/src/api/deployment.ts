import { HttpUtil } from '@/utils';
import { DeploymentJobSchema } from '@/generated/zod';
import type { DeploymentJob } from '@/generated/types';

export async function runDeploymentJob(
  path: string,
  payload: unknown,
  onProgress?: (job: DeploymentJob) => void,
): Promise<DeploymentJob> {
  // The deployment handlers bind JSON; HttpUtil sends a form unless told otherwise.
  const started = await HttpUtil.post(path, payload, {
    silent: true,
    headers: { 'Content-Type': 'application/json' },
  });
  if (!started.success) throw new Error(started.msg || 'Request failed');
  let job = DeploymentJobSchema.parse(started.obj);
  onProgress?.(job);
  const deadline = Date.now() + 13 * 60 * 1000;
  while (job.status === 'running') {
    if (Date.now() > deadline)
      throw new Error('The operation is still running; check the server logs.');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const response = await HttpUtil.get(
      `/panel/api/server/deployment/jobs/${encodeURIComponent(job.id)}`,
      { silent: true },
    );
    if (!response.success) throw new Error(response.msg || 'Unable to read operation status');
    job = DeploymentJobSchema.parse(response.obj);
    onProgress?.(job);
  }
  if (job.status !== 'done') throw new Error(job.error || 'Operation failed');
  return job;
}
