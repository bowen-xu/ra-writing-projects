import * as hostAgentGateways from "@research-assistant/workbench-sdk/agent-gateways";
import type { AgentMetadataInvoke } from "@research-assistant/data/agent";
import { translateCoreWorkspaceArgs, translateCoreWorkspaceError, translateCoreWorkspaceResult } from "./resourceWire";

interface HostAgentTransportBridge {
  readonly invokeAgentCommand?: AgentMetadataInvoke;
  readonly createRuntimeAgentGateway?: <T extends object>(name: string, production: T) => T;
  readonly resolveRuntimeAgentGateway?: <T>(name: string, production: T) => T;
  readonly invokePlatformCommand?: <T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T>;
  readonly listenPlatformEvent?: <T>(event: string, receive: (event: { readonly payload: T }) => void) => Promise<() => void>;
}

function bridge(): HostAgentTransportBridge {
  return hostAgentGateways as unknown as HostAgentTransportBridge;
}

export const invokeWritingAgentCommand: AgentMetadataInvoke = async (command, args, options) => {
  const fn = bridge().invokeAgentCommand;
  if (typeof fn !== "function") throw new Error(`Agent 宿主调用端口不可用：${command}`);
  try {
    return translateCoreWorkspaceResult(command, await fn(command, translateCoreWorkspaceArgs(command, args) ?? args, options));
  } catch (error) {
    throw translateCoreWorkspaceError(command, error);
  }
};

export function runtimeWritingAgentGateway<T extends object>(name: string, production: T): T {
  const fn = bridge().createRuntimeAgentGateway;
  return typeof fn === "function" ? fn(name, production) : production;
}

export function resolveWritingAgentGateway<T>(name: string, production: T): T {
  const fn = bridge().resolveRuntimeAgentGateway;
  return typeof fn === "function" ? fn(name, production) : production;
}

export async function invokeWritingPlatformCommand<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> {
  const fn = bridge().invokePlatformCommand;
  if (typeof fn !== "function") throw new Error(`平台命令端口不可用：${command}`);
  try {
    return translateCoreWorkspaceResult(command, await fn<T>(command, translateCoreWorkspaceArgs(command, args)));
  } catch (error) {
    throw translateCoreWorkspaceError(command, error);
  }
}

export function listenWritingPlatformEvent<T>(event: string, receive: (event: { readonly payload: T }) => void): Promise<() => void> {
  const fn = bridge().listenPlatformEvent;
  if (typeof fn !== "function") throw new Error(`平台事件端口不可用：${event}`);
  return fn<T>(event, receive);
}
