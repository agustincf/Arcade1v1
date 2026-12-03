#!/usr/bin/env node
// El ejecutable de `npx arcade1v1`. Toda la lógica vive en el agent-sdk
// (`runCli`, con sus tests); este paquete existe para que el nombre
// `arcade1v1` en npm sea nuestro y `npx arcade1v1 bench` funcione sin instalar
// nada antes.
import { runCli } from "@arcade1v1/agent-sdk/cli";

process.exitCode = await runCli(process.argv.slice(2));
