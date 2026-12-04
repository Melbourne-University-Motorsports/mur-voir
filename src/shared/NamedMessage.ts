// Copyright (c) 2021-2026 Littleton Robotics
// http://github.com/Mechanical-Advantage
//
// Use of this source code is governed by a BSD
// license that can be found in the LICENSE file
// at the root directory of this project.

/**
 * A message object with a name, typed by a message map: an interface from each message name to its data. A message
 * without data maps to `undefined`. Switching on `name` narrows `data`.
 */
export type NamedMessage<M> = {
  [K in keyof M & string]: { readonly name: K; readonly data: M[K] };
}[keyof M & string];

/** The arguments after a message name: its data, which may be left out when the message carries none. */
export type MessageData<M, K extends keyof M> = undefined extends M[K] ? [data?: M[K]] : [data: M[K]];

/** Sends one message from a map. */
export type MessageSender<M> = <K extends keyof M & string>(name: K, ...data: MessageData<M, K>) => void;
