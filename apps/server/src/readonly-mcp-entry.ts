import { startReadonlyMcpBridge } from './readonly-mcp-bridge.js';

await startReadonlyMcpBridge({
  startStdio: true,
  wsUrl: process.env.DIRECTORAI_WS_URL,
});
