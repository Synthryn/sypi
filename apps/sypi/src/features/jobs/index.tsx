import { createElement } from "react";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { Registration } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import {
  createJobs,
  findJob,
  isRunning,
  JOB_ACTIONS,
  nextExpiry,
  segmentText,
  selectJobs,
  visibleJobs,
} from "./model.ts";
import { createNative } from "../multiplexers/native.ts";
import { JobTray, JobViewer } from "./view.tsx";

/**
 * The commands the agent runs in the background: a tray in the right sidebar (state, running time,
 * exit chip, newest output, Cancel), a viewer for one job's output in the dock above the composer,
 * and a status segment (`jobs`) counting what still runs. Cancelling and reading output go through
 * the runtime's control, which only `main` has, so like questions it is built per client.
 */
export function jobsFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "jobs",
    install: ({ slots, client, app, actions, config }) => {
      const jobs = createJobs({ client, control: deps.control, config });
      const props = { client, jobs };
      const native = createNative({
        config,
        client,
        control: deps.control,
        cwd: () => app.get().runtime?.workspace ?? process.cwd(),
      });
      // The tray takes sidebar room only while it has jobs to list, so an idle sidebar stays closed.
      let tray: Registration | undefined;
      const offerTray = (): void => {
        const want =
          visibleJobs(selectJobs(client.get()), Date.now(), config.get().jobs).length > 0;
        if (want && tray?.active !== true) {
          const result = slots.register({
            slot: "sidebar.right",
            owner: "jobs",
            op: { kind: "add" },
            render: (() => createElement(JobTray, props)) as never,
          });
          tray = result.ok ? result.registration : undefined;
        } else if (!want) {
          tray?.dispose();
          tray = undefined;
        }
      };
      offerTray();
      const viewer = slots.register({
        slot: "session.dock",
        owner: "jobs",
        op: { kind: "add", placement: "before" },
        render: (() => createElement(JobViewer, props)) as never,
      });
      const segment: SegmentRender = ({ config: current, now }) =>
        segmentText(selectJobs(client.get()), now, current.jobs);
      slots.declare("statusline.segment.jobs", segment as never);
      // The status line redraws on app changes, so a changed job count nudges it.
      let counted = -1;
      const nudge = (): void => {
        const running = selectJobs(client.get()).filter(isRunning).length;
        if (running === counted) return;
        counted = running;
        app.set((state) => ({ ...state }));
      };
      // A finished job leaves the tray and segment on its own clock: redraw when the next is due.
      let expiry: ReturnType<typeof setTimeout> | undefined;
      const rearm = (): void => {
        clearTimeout(expiry);
        const due = nextExpiry(selectJobs(client.get()), Date.now(), config.get().jobs);
        if (due === undefined) return;
        expiry = setTimeout(() => {
          offerTray();
          app.set((state) => ({ ...state }));
        }, due);
      };
      const stops = [
        client.subscribe(offerTray),
        client.subscribe(nudge),
        client.subscribe(rearm),
        config.subscribe(offerTray),
        config.subscribe(rearm),
        jobs.watch(),
      ];
      rearm();
      const undo = [
        actions.provide({
          id: JOB_ACTIONS.open,
          title: "Open a background job",
          run(ref) {
            const job = findJob(selectJobs(client.get()), ref, isRunning);
            if (job === undefined) return jobs.open(ref);
            return native.open("jobs", job.id, job.label, () => jobs.open(ref));
          },
        }),
        actions.provide({
          id: JOB_ACTIONS.close,
          title: "Close the job view",
          run: () => jobs.close(),
        }),
        actions.provide({
          id: JOB_ACTIONS.cancel,
          title: "Cancel a background job",
          run: (ref) => jobs.cancel(ref),
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        native.dispose();
        for (const stop of stops) stop();
        clearTimeout(expiry);
        if (viewer.ok) viewer.registration.dispose();
        tray?.dispose();
      };
    },
  };
}
