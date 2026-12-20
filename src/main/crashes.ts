const MOST = 3;
const WITHIN_MS = 60_000;

/** Counts crashes of the page. Reloading is worth trying, but not over and over. */
export class Crashes {
  private times: number[] = [];

  /** Records a crash, and says whether to reload without asking. */
  shouldReload(now = Date.now()): boolean {
    this.times = [...this.times.filter((time) => now - time < WITHIN_MS), now];
    return this.times.length <= MOST;
  }

  /** Starts counting again, after the user chose to keep trying. */
  forget(): void {
    this.times = [];
  }
}
