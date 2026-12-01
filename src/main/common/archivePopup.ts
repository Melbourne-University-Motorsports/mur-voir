// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

// File > Download Runs…: what the popup (www/download.html) asks of the main process. Desktop saves runs to files
// and opens them from a cache file; Lite keeps them in memory. Those parts come from ArchivePopupPlatform.

import { DownloadToMain, MainToDownload } from "../../shared/MainMessages";
import { MessageSender, NamedMessage } from "../../shared/NamedMessage";
import { ArchiveClient, RunRef } from "../../shared/mur/archive";
import { ArchiveJob, JobKind, JobSink } from "../../shared/mur/archiveJob";

export type SinkFactory = (name: string) => JobSink | Promise<JobSink>;

export interface ArchivePopupPlatform {
  /** Sends a message to the popup. */
  send: MessageSender<MainToDownload>;
  /** The archive the popup lists, or null when there is none yet (desktop before any MUR connection). */
  client(): ArchiveClient | null;
  /** The run the popup means by a name: the listed vehicle's, unless a ?run= link named another. */
  runRef(name: string, client: ArchiveClient | null): RunRef;
  /** The archive client for a run's vehicle. */
  clientFor(run: RunRef, listed: ArchiveClient): ArchiveClient;
  /** Where downloads go. Null when the person cancelled the save dialog. */
  downloadSinks(names: string[]): Promise<{ makeSink: SinkFactory; destination: string | null } | null>;
  /** A sink that opens the run in the hub once it has arrived. */
  openSinks(run: RunRef): Promise<SinkFactory>;
  /** Opens the run in a new browser tab instead (Lite). */
  openInNewTab?(run: RunRef): void;
  /** The shareable link to a run. */
  runLink(run: RunRef): string;
  copyText(text: string): Promise<boolean>;
  /** Closes the popup. */
  close(): void;
  /** A job started or stopped running. Lite keeps the popup open while one runs. */
  busyChanged?(busy: boolean): void;
  /** An opened run is in the hub. */
  opened(): void;
}

export class ArchivePopup {
  private job: ArchiveJob | null = null;

  constructor(private readonly platform: ArchivePopupPlatform) {}

  async handle(message: NamedMessage<DownloadToMain>) {
    const platform = this.platform;
    const client = platform.client();
    switch (message.name) {
      case "load":
        if (client === null) return platform.send("need-connection");
        try {
          const page = await client.listRuns({ before: message.data.before });
          platform.send("set-runs", { ...page, append: message.data.before !== null });
        } catch (error) {
          platform.send("list-error", error instanceof Error ? error.message : String(error));
        }
        break;

      case "download": {
        if (client === null) return platform.send("need-connection");
        const names = message.data;
        if (this.job?.running || names.length === 0) return;
        const target = await platform.downloadSinks(names);
        if (target === null) return;
        this.start(client, "download", names, target.makeSink, target.destination);
        break;
      }

      case "open": {
        if (client === null) return platform.send("need-connection");
        const run = platform.runRef(message.data.name, client);
        if (message.data.how === "newTab" && platform.openInNewTab) {
          platform.openInNewTab(run);
          platform.close();
          return;
        }
        if (this.job?.running) return;
        this.start(platform.clientFor(run, client), "open", [run.name], await platform.openSinks(run));
        break;
      }

      case "retry":
        if (this.job !== null && !this.job.running) void this.run(this.job);
        break;

      case "cancel-job":
        this.job?.cancel();
        this.job = null;
        platform.busyChanged?.(false);
        platform.send("set-job", null);
        break;

      case "copy-link": {
        const link = platform.runLink(platform.runRef(message.data, client));
        platform.send("link-copied", { ok: await platform.copyText(link), link });
        break;
      }

      case "close":
        platform.close();
        break;

      default: {
        const unknown: never = message;
        console.warn("Unknown message from the Download runs popup", unknown);
      }
    }
  }

  /** The popup closed: stop any job. */
  closed() {
    this.job?.cancel();
    this.job = null;
  }

  private start(
    client: ArchiveClient,
    kind: JobKind,
    names: string[],
    makeSink: SinkFactory,
    destination: string | null = null
  ) {
    this.job?.cancel();
    const job = new ArchiveJob(
      client,
      kind,
      names,
      makeSink,
      (state) => {
        if (this.job === job) this.platform.send("set-job", state);
      },
      destination
    );
    this.job = job;
    void this.run(job);
  }

  private async run(job: ArchiveJob) {
    this.platform.busyChanged?.(true);
    const done = await job.run();
    if (this.job !== job) return;
    this.platform.busyChanged?.(job.running);
    if (!done || job.state.kind !== "open") return;
    this.job = null;
    this.platform.opened();
  }
}
