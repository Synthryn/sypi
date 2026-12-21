/** A promise and the function that settles it, for the start-up steps that wait on a first frame. */
export function signal(): [Promise<void>, () => void] {
  let fire!: () => void;
  const fired = new Promise<void>((begin) => {
    fire = begin;
  });
  return [fired, fire];
}
