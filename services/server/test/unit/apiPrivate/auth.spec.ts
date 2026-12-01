import { expect } from "chai";
import express from "express";
import type { Server } from "http";
import net from "net";
import type { AddressInfo } from "net";
import {
  isValidPrivateToken,
  privateAuth,
  requireOriginFormTarget,
} from "../../../src/server/apiPrivate/auth";

const TOKEN = "sourcify-test-token";

describe("private API auth", function () {
  describe("isValidPrivateToken", function () {
    it("accepts the configured token", function () {
      expect(isValidPrivateToken(`Bearer ${TOKEN}`, TOKEN)).to.be.true;
      expect(isValidPrivateToken(`bearer ${TOKEN}`, TOKEN)).to.be.true;
    });

    it("refuses a wrong or malformed header", function () {
      for (const header of [
        undefined,
        "",
        TOKEN,
        "Bearer",
        "Bearer ",
        "Bearer wrong",
        `Bearer ${TOKEN}x`,
        `Basic ${TOKEN}`,
      ]) {
        expect(isValidPrivateToken(header, TOKEN), String(header)).to.be.false;
      }
    });

    it("refuses each header when no token is configured", function () {
      for (const token of [undefined, ""]) {
        expect(isValidPrivateToken("Bearer undefined", token)).to.be.false;
        expect(isValidPrivateToken("Bearer ", token)).to.be.false;
        expect(isValidPrivateToken(undefined, token)).to.be.false;
      }
    });
  });

  describe("middlewares", function () {
    let server: Server;
    let port: number;

    // Sends a raw request line. HTTP clients normalize the request target.
    const request = (requestLine: string, token?: string): Promise<number> =>
      new Promise((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1");
        let data = "";
        socket.on("data", (chunk) => (data += chunk));
        socket.on("error", reject);
        socket.on("close", () => resolve(parseInt(data.split(" ")[1])));
        socket.write(
          `${requestLine} HTTP/1.1\r\nHost: localhost\r\n` +
            (token ? `Authorization: Bearer ${token}\r\n` : "") +
            "Content-Length: 0\r\nConnection: close\r\n\r\n",
        );
      });

    before(function (done) {
      const app = express();
      app.use(requireOriginFormTarget);
      app.use("/private", privateAuth(TOKEN));
      app.post("/private/replace-contract", (_req, res) => {
        res.sendStatus(200);
      });
      app.get("/v2/contracts/:chainId", (_req, res) => {
        res.sendStatus(200);
      });
      server = app.listen(0, () => {
        port = (server.address() as AddressInfo).port;
        done();
      });
    });

    after(function (done) {
      server.close(done);
    });

    it("lets a private request with the token pass", async function () {
      expect(await request("POST /private/replace-contract", TOKEN)).to.equal(
        200,
      );
    });

    it("does not guard the public routes", async function () {
      expect(await request("GET /v2/contracts/1?limit=1")).to.equal(200);
    });

    it("refuses a private request without the token", async function () {
      for (const target of [
        "/private/replace-contract",
        "/private/replace-contract/",
        "/PRIVATE/replace-contract",
        "/private/replace-contract?x=1",
        "/private",
        "/private/unknown",
      ]) {
        expect(await request(`POST ${target}`), target).to.equal(401);
        expect(await request(`POST ${target}`, "wrong"), target).to.equal(401);
      }
    });

    it("refuses a request target that is not in origin form", async function () {
      for (const target of [
        "http://localhost/private/replace-contract",
        "/private/replace-contract#",
        "http://localhost/v2/contracts/1?limit=99999",
        "/v2/contracts/1#?limit=99999",
      ]) {
        expect(await request(`POST ${target}`), target).to.equal(400);
        expect(await request(`POST ${target}`, TOKEN), target).to.equal(400);
      }
    });
  });
});
