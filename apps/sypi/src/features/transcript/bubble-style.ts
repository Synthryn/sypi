export const BUBBLE_WIDTH = {
  "1/2": "max-w-1/2",
  "2/3": "max-w-2/3",
  "3/4": "max-w-3/4",
  "4/5": "max-w-4/5",
  full: "max-w-full",
} as const;

/** One row is 1 rem, which is spacing step 4. */
export const PADDING_Y = ["py-0", "py-4", "py-8", "py-12"] as const;
