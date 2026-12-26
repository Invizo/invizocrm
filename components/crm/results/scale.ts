const LOW = 0.05;
const HIGH = 2600;

/** Where a waiting time stands on the line, in percent. Each step to the right is a multiple of the one before. */
export const along = (minutes: number) => (Math.log(Math.min(HIGH, Math.max(LOW, minutes)) / LOW) / Math.log(HIGH / LOW)) * 100;
