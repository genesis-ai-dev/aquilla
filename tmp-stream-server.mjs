// Scratch helper (deleted before finishing): hands the Bible IDML to the page
// and takes the exported IDML back.
import http from "node:http";
import fs from "node:fs";

const BIBLE =
    "C:/Users/marti/Desktop/FrontierRnD/Test Files/Biblica Global Publishing/BIBLE Files/Russian Full Bible/18JOB-22SNG_rusNRT23-FB_lux#2.idml";
const OUT = "tmp-export-3-JOB-SNG.idml";

http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    if (req.method === "OPTIONS") return res.end();
    if (req.method === "GET" && req.url === "/bible") {
        res.setHeader("Content-Type", "application/octet-stream");
        return fs.createReadStream(BIBLE).pipe(res);
    }
    if (req.method === "POST" && req.url === "/export") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
            const body = Buffer.concat(chunks);
            fs.writeFileSync(OUT, body);
            console.log(`wrote ${OUT} ${body.length} bytes`);
            res.end(String(body.length));
        });
        return;
    }
    res.statusCode = 404;
    res.end();
}).listen(8991, "127.0.0.1", () => console.log("listening 8991"));
