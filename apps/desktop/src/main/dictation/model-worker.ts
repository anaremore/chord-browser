/** One job with a speech model's files (model-job.ts), in a thread of its own: out/main/speech-model.js, started for it and ended after. It says how far it is, and then its answer. */
import { parentPort, workerData } from 'node:worker_threads';
import { runModelJob, type ModelJob } from './model-job';

void runModelJob(workerData as ModelJob, (bytes) => parentPort!.postMessage({ did: bytes })).then((answer) => parentPort!.postMessage(answer));
