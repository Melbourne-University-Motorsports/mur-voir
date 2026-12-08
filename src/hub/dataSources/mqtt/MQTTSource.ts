// Copyright (c) 2026 Melbourne University Motorsports. Based on AdvantageScope (BSD-3-Clause, © Littleton Robotics).
// https://github.com/Melbourne-University-Motorsports/mur-voir
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

import type { MqttClient } from "mqtt";
import mqtt from "mqtt/dist/mqtt.esm";
import { LiveStatusSummary } from "../../../shared/LiveStatus";
import Log from "../../../shared/log/Log";
import { DEFAULT_MQTT_SETTINGS, normaliseMQTTSettings } from "../../../shared/MQTTSettings";
import DecodedLiveSource from "../DecodedLiveSource";
import { LiveDataSourceStatus } from "../LiveDataSource";
import { mqttCredentials } from "./MQTTConfig";
import { parseMQTTPayload } from "./MQTTPayload";

/** Direct broker debug connection. All transport is WebSocket, including Electron. */
export default class MQTTSource extends DecodedLiveSource {
  protected readonly staleAfter = 1;
  protected readonly offlineAfter = 5;
  private client: MqttClient | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private detail = "Connecting to broker";
  private retryAttempt = 0;

  connect(
    address: string,
    status: (status: LiveDataSourceStatus) => void,
    output: (log: Log, time: () => number) => void
  ) {
    super.connect(address, status, output);
    const settings = normaliseMQTTSettings(window.preferences?.mqttConnections?.[address] ?? DEFAULT_MQTT_SETTINGS);
    const credentials = mqttCredentials.get(address);
    this.client = mqtt.connect(address, {
      reconnectPeriod: 0,
      connectTimeout: 10000,
      clean: true,
      username: credentials?.username || undefined,
      password: credentials?.password || undefined
    });
    const client = this.client;
    client.on("connect", () => {
      if (this.status === LiveDataSourceStatus.Stopped) return;
      client.subscribe(settings.topic, (error, granted) => {
        if (this.status === LiveDataSourceStatus.Stopped) return;
        if (error || !granted?.length || granted.some((g) => g.qos === 128)) {
          this.detail = "Broker rejected subscription: " + (error?.message ?? settings.topic);
          this.backend = "error";
          this.setStatus(LiveDataSourceStatus.Error);
          client.end(true);
          return;
        }
        this.backend = "connected";
        this.detail = "Broker connected · " + settings.topic;
        this.retryAttempt = 0;
        this.setStatus(LiveDataSourceStatus.Active);
      });
    });
    client.on("error", (error) => {
      this.detail = "Broker: " + error.message;
      this.backend = "error";
      this.setStatus(LiveDataSourceStatus.Error);
    });
    client.on("close", () => {
      if (this.status === LiveDataSourceStatus.Stopped) return;
      this.backend = "error";
      if (!this.detail.startsWith("Broker:")) this.detail = "Broker disconnected";
      this.setStatus(LiveDataSourceStatus.Error);
      if (this.retryTimer !== null) return;
      const delay = Math.min(30000, 500 * 2 ** Math.min(this.retryAttempt++, 6));
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.backend = "connecting";
        this.detail = "Reconnecting to broker";
        client.reconnect();
      }, delay);
    });
    client.on("message", (topic, payload) => {
      if (this.status === LiveDataSourceStatus.Stopped || !this.log) return;
      const now = Date.now();
      const receivedNs = BigInt(now) * 1000000n;
      for (const sample of parseMQTTPayload(topic, payload, settings)) this.put(sample, receivedNs, now);
    });
  }
  stop() {
    super.stop();
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.client?.end(true);
    this.client?.removeAllListeners();
    this.client = null;
  }
  getLiveStatus(): LiveStatusSummary {
    return this.summary(this.detail);
  }
}
