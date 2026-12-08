/** The public gateway probe exposes liveness and the console login mode. */
export interface GatewayHealthResponse {
  status: 'ok';
  webAuthConfigured: boolean;
}
