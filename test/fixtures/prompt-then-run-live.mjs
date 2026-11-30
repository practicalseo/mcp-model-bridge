// Test helper: does what `npm run setup` does before deploying. It answers one question
// from its input, then starts a command through runLive. The command only finishes once
// its own input has ended. The test keeps this script's input open the whole time.
import { prompt, runLive } from "../../scripts/lib.mjs";

const answer = await prompt("Deploy? (y/N): ");
const child = `"${process.execPath}" -e "process.stdin.on('end',()=>{console.log('child-input-ended');process.exit(0)});process.stdin.resume()"`;
const result = await runLive(child);
console.log(`answer=${answer} status=${result.status}`);
process.exit(0);
