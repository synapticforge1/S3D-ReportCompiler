// Copyright (c) 2026 Jon Marcum
// SPDX-License-Identifier: MIT
/**
 * The build and every control, as tests (bun-migration step 5; 🔒 owner 2026-10-26: "yes add the
 * test suite"). `node:test` + `node:assert` only, so the same file runs on both runners:
 *
 *   bun run test        # bun test
 *   bun run test:node   # node --test
 *
 * Each case runs the build with the runtime that runs the test (`process.execPath`) and asserts
 * the outcome AND its reason — a negative control caught by a different check is a bad control
 * (★ 2.1). Needs Chrome (it renders). The last test refuses a control file no test exercises.
 *
 * Expected values are the build's own output, measured 2026-10-28 on the 13 committed samples
 * (cmem/testing.md § Test suite); a change to them is a finding, re-recorded on purpose.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MAIN = join(ROOT, "main.ts");
const CONTROLS = join(ROOT, "tests", "controls");
const SAMPLES = join(ROOT, "tests", "HTMLFilesToBeCompiled");
const TIMEOUT = 300_000;
/** A 1x1 PNG of solid black (task 18 item 4: text over an image, read from its pixels). */
const BLACK_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";
/**
 * Small images in each format the pixel check decodes (task 18 item 5), made by a scratch encoder
 * (PNG, GIF) and by Chrome's canvas (JPEG, WebP): each must be drawn as its source.
 */
const IMAGE_FORMATS: [string, string, string][] = [
  [
    "a PNG with alpha",
    "image/png",
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAYAAAD+Bd/7AAAAk0lEQVR4nHXDoRHDMAwF0N8RuoBAkXmoYAYwMdEAXsF/BE+guzDjYLEsYFCkiTpB3917AYDgLf8C5Q0pH9FyqJXTWBq9dI8yIstMoH4g9RCtp1ptxtrpdXjUGVmvBHhAeIqyqbEbOeicHrwieSewTshqoqurrWFck74uj3VHrieB3SC7i+6htqdxX/R9e+wncn/zB2MDRvGkEBGHAAAAAElFTkSuQmCC",
  ],
  [
    "a 16-bit PNG",
    "image/png",
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGEAIAAAAh95TvAAAA5klEQVR4nH3GIXKEMBQA0L83KPVNZqgJmspI1n9EVoAPR8jnBtkLwGTVx7I2jh7gM9MaOFA70wP0qXeBP0rDpXhVb/BTvPx/ADCmKJQ2VflurTF13fWmaq5Exjg3zabyQ87GhHCcpop3AEAsS6WxrT+sRWyarsfW3YgQvZ9mbAPljBjjcWKbHgBAVNdK09hcrSVyrutp9AMRUQjTTGO850yU0nHSuD4BgLlplObF3axl9r7reQlExBzjNPOSHjkzr+tx8rJ9AoCIc0rL7gdrRULoetnjnUgkpWmWfX3mLLJtxyn71/cveBxuq38aB4kAAAAASUVORK5CYII=",
  ],
  [
    "a palette PNG with transparency",
    "image/png",
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAMAAADJ2y/JAAAADFBMVEX/AAAA/wAAAP8UFBTU5U5gAAAAAnRSTlP/gAgPs2oAAAAiSURBVHicY2RgZGT8y8jIyMDIxAzGDFCakQFKMzHA5WAYADdHAUF1wB7lAAAAAElFTkSuQmCC",
  ],
  [
    "a 1-bit grey PNG",
    "image/png",
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGAQAAAADWfuJWAAAADklEQVR4nGMMZVjFAMUAEQcC//Lm+cUAAAAASUVORK5CYII=",
  ],
  [
    "an interlaced PNG",
    "image/png",
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAYAAAGJAu9tAAAAjklEQVR4nHXIoQ3DMBgF4ecRsoBBUHmpoQcwMfEAWSH/CJnAkplxcFgWMCjyQlepUkFBwSedzknCmSJOPWKKckHrJxT6xtVPnNJK0Kov57X8DPn0pKRMTTszNeR7pvSd2huz3zg9FrwW/SPZE2+RYJliG2Y71Q4ua0w7kUbGj40wdso4sNGo4+QaN3O8eAMLOU+0izlt2AAAAABJRU5ErkJggg==",
  ],
  [
    "a GIF with transparency",
    "image/gif",
    "R0lGODlhCAAGAPcAAAAAAP8AAAAA/28RJ5RsNLnHQd4iTgN9WyjYaE0zdXKOgpfpj7xEnOGfqQb6titVw1Cw0HUL3Zpm6r/B9+QcBAl3ES7SHlMtK3iIOJ3jRcI+UueZXwz0bDFPeVaqhnsFk6BgoMW7reoWug9xxzTM1Fkn4X6C7qPd+8g4CO2TFRLuIjdJL1ykPIH/SaZaVsu1Y/AQcBVrfTrGil8hl4R8pKnXsc4yvvONyxjo2D1D5WKe8of5/6xUDNGvGfYKJhtlM0DAQGUbTYp2Wq/RZ9QsdPmHgR7ijkM9m2iYqI3ztbJOwtepz/wE3CFf6Ua69msVA5BwELXLHdomKv+BNyTcREk3UW6SXpPta7hIeN2jhQL+kidZn0y0rHEPuZZqxrvF0+Ag4AV77SrW+k8xB3SMFJnnIb5CLuOdOwj4SC1TVVKuYncJb5xkfMG/ieYalgt1ozDQsFUrvXqGyp/h18Q85OmX8Q7y/jNNC1ioGH0DJaJeMse5P+wUTBFvWTbKZlslc4CAgKXbjco2mu+RpxTstDlHwV6izoP926hY6M2z9fIOAhdpDzzEHGEfKYZ6NqvVQ9AwUPWLXRrmaj9Bd2SchIn3ka5SntOtq/gIuB1jxUK+0mcZ34x07LHP+dYqBvuFEyDgIEU7LWqWOo/xR7RMVNmnYf4CbiNde0i4iG0TlZJuorfJr9wkvAF/ySba1ks143CQ8JXr/bpGCt+hFwT8JClXMU6yPnMNS5hoWL3DZeIecgd5fyzUjFEvmXaKppvls8BAwOWbzQr22i9R51Ss9HkHAZ5iDsO9G+gYKA1zNTLOQlcpT3yEXKHfacY6duuVgxDwkDVLnVqmqn8Bt6RcxMm30e4S3hNt6zjI+F0jBYJ+EqfZH8w0LPGPORbqRjtFU2CgYIX7bapWes+xh/QMlBlnoT7CrmMdu4h4yK3T1dIu4veJ7xzk/EE/CWaaFov1I7BQMNWrPfoGSh9hV0S8ZGkXcY5yfrPNi9gomP2DpSLeskc5v2yUzJHv2bZK5tul8yH5BAEyAAAALAAAAAAIAAYAAAg5AAEECAAgQAAAAQIEABAgAIAAAQIACBAAQIAAAAAECAAgQAAAAQIEABAgAIAAAQIACBAAQIAAAAICADs=",
  ],
  [
    "an interlaced GIF",
    "image/gif",
    "R0lGODlhCAAGAPcAAAAAAP8AAAAA/28RJ5RsNLnHQd4iTgN9WyjYaE0zdXKOgpfpj7xEnOGfqQb6titVw1Cw0HUL3Zpm6r/B9+QcBAl3ES7SHlMtK3iIOJ3jRcI+UueZXwz0bDFPeVaqhnsFk6BgoMW7reoWug9xxzTM1Fkn4X6C7qPd+8g4CO2TFRLuIjdJL1ykPIH/SaZaVsu1Y/AQcBVrfTrGil8hl4R8pKnXsc4yvvONyxjo2D1D5WKe8of5/6xUDNGvGfYKJhtlM0DAQGUbTYp2Wq/RZ9QsdPmHgR7ijkM9m2iYqI3ztbJOwtepz/wE3CFf6Ua69msVA5BwELXLHdomKv+BNyTcREk3UW6SXpPta7hIeN2jhQL+kidZn0y0rHEPuZZqxrvF0+Ag4AV77SrW+k8xB3SMFJnnIb5CLuOdOwj4SC1TVVKuYncJb5xkfMG/ieYalgt1ozDQsFUrvXqGyp/h18Q85OmX8Q7y/jNNC1ioGH0DJaJeMse5P+wUTBFvWTbKZlslc4CAgKXbjco2mu+RpxTstDlHwV6izoP926hY6M2z9fIOAhdpDzzEHGEfKYZ6NqvVQ9AwUPWLXRrmaj9Bd2SchIn3ka5SntOtq/gIuB1jxUK+0mcZ34x07LHP+dYqBvuFEyDgIEU7LWqWOo/xR7RMVNmnYf4CbiNde0i4iG0TlZJuorfJr9wkvAF/ySba1ks143CQ8JXr/bpGCt+hFwT8JClXMU6yPnMNS5hoWL3DZeIecgd5fyzUjFEvmXaKppvls8BAwOWbzQr22i9R51Ss9HkHAZ5iDsO9G+gYKA1zNTLOQlcpT3yEXKHfacY6duuVgxDwkDVLnVqmqn8Bt6RcxMm30e4S3hNt6zjI+F0jBYJ+EqfZH8w0LPGPORbqRjtFU2CgYIX7bapWes+xh/QMlBlnoT7CrmMdu4h4yK3T1dIu4veJ7xzk/EE/CWaaFov1I7BQMNWrPfoGSh9hV0S8ZGkXcY5yfrPNi9gomP2DpSLeskc5v2yUzJHv2bZK5tul8yH5BAAyAAAALAAAAAAIAAYAQAg5AAEMMJCAwQMJFShc0NABxAgTKRQ0gDDBQgYOHwogWOAgAoULGh5IqIBhg4cQJDJw+CCiBIoVLgICADs=",
  ],
  [
    "an animated GIF",
    "image/gif",
    "R0lGODlhCAAGAPcAAAAAAP8AAAAA/28RJ5RsNLnHQd4iTgN9WyjYaE0zdXKOgpfpj7xEnOGfqQb6titVw1Cw0HUL3Zpm6r/B9+QcBAl3ES7SHlMtK3iIOJ3jRcI+UueZXwz0bDFPeVaqhnsFk6BgoMW7reoWug9xxzTM1Fkn4X6C7qPd+8g4CO2TFRLuIjdJL1ykPIH/SaZaVsu1Y/AQcBVrfTrGil8hl4R8pKnXsc4yvvONyxjo2D1D5WKe8of5/6xUDNGvGfYKJhtlM0DAQGUbTYp2Wq/RZ9QsdPmHgR7ijkM9m2iYqI3ztbJOwtepz/wE3CFf6Ua69msVA5BwELXLHdomKv+BNyTcREk3UW6SXpPta7hIeN2jhQL+kidZn0y0rHEPuZZqxrvF0+Ag4AV77SrW+k8xB3SMFJnnIb5CLuOdOwj4SC1TVVKuYncJb5xkfMG/ieYalgt1ozDQsFUrvXqGyp/h18Q85OmX8Q7y/jNNC1ioGH0DJaJeMse5P+wUTBFvWTbKZlslc4CAgKXbjco2mu+RpxTstDlHwV6izoP926hY6M2z9fIOAhdpDzzEHGEfKYZ6NqvVQ9AwUPWLXRrmaj9Bd2SchIn3ka5SntOtq/gIuB1jxUK+0mcZ34x07LHP+dYqBvuFEyDgIEU7LWqWOo/xR7RMVNmnYf4CbiNde0i4iG0TlZJuorfJr9wkvAF/ySba1ks143CQ8JXr/bpGCt+hFwT8JClXMU6yPnMNS5hoWL3DZeIecgd5fyzUjFEvmXaKppvls8BAwOWbzQr22i9R51Ss9HkHAZ5iDsO9G+gYKA1zNTLOQlcpT3yEXKHfacY6duuVgxDwkDVLnVqmqn8Bt6RcxMm30e4S3hNt6zjI+F0jBYJ+EqfZH8w0LPGPORbqRjtFU2CgYIX7bapWes+xh/QMlBlnoT7CrmMdu4h4yK3T1dIu4veJ7xzk/EE/CWaaFov1I7BQMNWrPfoGSh9hV0S8ZGkXcY5yfrPNi9gomP2DpSLeskc5v2yUzJHv2bZK5tul8yH/C05FVFNDQVBFMi4wAwEAAAAh+QQAMgAAACwAAAAACAAGAAAIOQADBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECBAgQIECAAAECAgAh+QQAMgAAACwAAAAACAAGAAAIOQAFCBAgQIAAAQIECBAgQIAAAQIECBAgQIAAAQIECBAgQIAAAQIECBAgQIAAAQIECBAgQIAAAQICAgA7",
  ],
  [
    "a JPEG",
    "image/jpeg",
    "/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAeACgDASIAAhEBAxEB/8QAGgAAAwEAAwAAAAAAAAAAAAAAAAECCAQHCf/EACYQAAECBAQHAQAAAAAAAAAAAAEAAgMEBgcFCBIUERMVISIxUUH/xAAWAQEBAQAAAAAAAAAAAAAAAAAHBgX/xAAgEQABAwQDAQEAAAAAAAAAAAABAAIEAwURIRIiYTHw/9oADAMBAAIRAxEAPwDpUlQSmSt9ZXcrtsbjWKpmoahpnqGMTm658zv5qFr0TUVjfFkVrRwaxo7AevqxYUUNAJTtersyGzm/Jyca/eLAJKglb/zSZXLY25sTU1RU7TPT8Yk9ryJnfzUXRrmoTHeL4rmni1zh3H79Xn6SkS10W1Rlo+I6kXNshhe3IHqCUKCUJDoQ+g0oivM7rlEqCUyVBKL4EQaSncJZ2kSoJTJUEpHgRBpGtwlnaRKFJKFe0Io4BQFeWea//9k=",
  ],
  // WebP by the check's own decoder (task 18 7b), each from Chrome's canvas encoder: lossy, lossless,
  // lossy with an ALPH chunk, a four-colour palette (indices bundled four a pixel); and the lossy
  // WEBP below
  [
    "a lossless WebP",
    "image/webp",
    "UklGRtgJAABXRUJQVlA4WAoAAAAgAAAAPAAAJAAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDhM6gcAAC88AAkADXUhov8BipJkm7at6mtbB9e2zWfbtm3btm3btm3btjFi7THmXOveL6AD27Zp2+oP37ZtI7Id2Zlt27Zt27Zt27a9e/dA27Zp27ZtxZz7sm3btm3btm3btm3btm3b295jrWAtSTIYTyQnO8uSf9jz6QE4YrEhAAAAAAAAAAAAgBcX2QGMe+mCILD6R+ODq2f5ESx196ngjtX2BgAAAAAAAAAAAAAAgHLUHU6dApy04xcLgG3065uDV+a/soTjiMWGwISj/iXLEFmGypiDmdNMBqbsOjwmEsgyRBajoVgZc/D5TqMwZPbq0zHkt+MvYcjcZWexBk3+Zw1kGSLLEFmzTYaYAwAWnWlZZzMHTQbmwEnu/O9GAIAMRgYDwdDg8c+/0VCKDOaiB28GGy61kVUVpEKRoVCsSkgGo4KBUiSjTkbFqFhV6bHG185GtSoFNqh3KSpGqRgoksFIt1/5PPhmiu8ARQajYlWyKoORoagYkayqYKgYGSRRZChUjIqzWaVQZCgySMUKBeONimSIe1IoAGy4zIZYDaFIGMmqilEVjAxGxqiMFRn3ZpViRCJeMHXrlcFxuz0F5kz3PwqVQsXIYFS8ISqSoUhGVaxSl15/EVmGSBgZo1SKCpIwKlapGBkiQ3GB6ECKK2RFwlApzuYQKhgVCsWojFUvgGKgRmQo7o1iJZHDZOXQ06c/gJ0z/X+wVKsKkXH/3mre4nqqDF+s4I3HBtAjPlkb7D31nZJVGQq0tp5RjkqRIUoiJ1Pbl8S/VQolPLYig1Gh1C//b/DFvaMi33EAIBTFiFfKpHIUqtUgh4EapViJchCjCkbGG5GhBAIM9Y3HI0uR9prujiZD3FuHo98EP+86TyqnRDmiYhVaOE3lvNIK8HxRJAzVyhf3jYJN5S6Y5BWwydcLYABQSeVC3rwgLxfyFh5v/uPfwTnjj0lUiJLKAWAU+vPuc8l6lr4/807QZYt1oBQVlM1bTs4sNeQLCkDwVmTG5VQoG3+3gAY4QGnefH0SOUo+by7nj7Xc1OCcCUdnqKxVGQqVUFzOKjWXty5briWLMnkbtsec4OvN7v5t8vH+Hme0Cw4+Fmyyz+HZvF237i1hSEEqVmQoMse8fzLYfcYDfcer5O3gM8YER6/xxcib7v/l3dPBMnsfAH6dYjwAQt5qRC4HALCHP528+3BNhlCgGBWMhAGA6nK5vBmFxrMGwArbHTDsjofcXbvvfrrvvdfArDNPemajnf4eb0zKzHs3AU8sd0OQW+X6dWrT3JuEoViF7jbLgRqCdbmYNyiFgordDCe97Te/PvbxQb1ee7/ZP/9Jb44+LzyzzME7PrvhLp8utBgAIW9xmkSRMSoTsnTEV3OBfSZ9C0MNeavR1wiCHGbIHU+Ovu6e5Mlxm+0OdrngTNDq97+Mu+myJn//7/EVbmCIbMiboyhOZzTsKwBWiyzFvI1d/3TwyuX7YmRczkqP1z8ZecN9JbdWux++n3DTBc+uu2eSN6fY9OkhyjjeBy/9PzOFQqGooHe/expt8tafrahgIBjFD8wGn/8gQ6hEhlCXuurWJv6e1u5ywZlh3sCn7lvnzxcYdxSJQqFIfqZeWngdMPblW8B2r/3z3LdefvKvWVOwa9fbD6x63UlB4JTtl05B6I8r9r2+9AJVv++80BC4fdJTwaTn1sxgTH526mnjvD1fl+33X/7p77/+mwAcuPPZ4MCTdy0jOnKf8wEY+/ItAHw6wyrXTn5g42f3pCRFv7x9+f4PFWycu/UZy++xWugvmF/Bf/8NJQBFv5xkz6N2DPMaP7un5RJTg7+e/LTK9wZ+eAR4b9Yj/EtdphurBKgCyXOYAwDAF5iGrbEHEo5HlnkYzH502S+wFM7DRAAgrI+LAECX6cZ6Yf5JT9p8aQB2OP/R8a9/3fDGyeCz+fYNUCt9NBu4YZa3ymwMwlJPfnopwLPohCzIr1gL7wA8h9GzHvHnPRsucc+GPVe9/hYsB9B6whHXvvet1W57dZkH3gbjX/86Abprr03AmVu/Vb4G4wB+QR3uxnIAX2BPnIZ22A4bYiLA7EeXBUdhFl4FmIgbAcAIONUfC0++4Zbbgz2PP2PH8x5t9c//Pptv34TxhlneenLuu0HdnBO6wNpXHQcu3+ggsOoNRzlABzTiWUzCzxiBT5AxcQtex2lYFwCAO1e9/ii8juUAwK+wKUffaM0NwOi3vr1vqRmWeeDtSLTEMdd4XZNRLVv6RXEhFseqyGJci4vRHmBlPIk6bIARuAgAgBMfuBjsufSWd556f/03f352wckj0M+uCDqMvF+jeuBK5/acfYKAcPlGBwEArl3nsEBQj1dwLY7EswDgI/yC9gjlFwH8inWxH9pjHnbBcoio34w5TF1/rPTd3wbc+Xrqp+9CU0xbb4FW448QAS7c5Giw4UWHJih16AtQB59XjzYYhEz5A3gIywOAmwGuxb4rbnsL6qERWR+n/fj3x6585sv3f9jlgLPBcYftCrpP+Pj0dRfou/AU5XmZiAPXfRR0vX5pwIg9AJ0BLkIGpR0e+vkS8MPE2xhAdL8cDAC0m3QU8M9f/wVg+T1WazXBiK0mGEEj4igTX3wZPLfovKDoV8rxOlc+Di7beMmqAW8+znDVk9/1+qUBAHRGGcoPE28zPwel6GcIXl3gPDDqtZ2yQEW/MuiQ92497L5RwWrbLleBBgA=",
  ],
  [
    "a lossy WebP with an alpha chunk",
    "image/webp",
    "UklGRjQGAABXRUJQVlA4WAoAAAAwAAAAMQAAHQAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZBTFBISQEAAA2QQlvbsU3nXv+fbNs26zh5Jtq2bdv2THUzkm0byeYd3u993o89IiYAQwUEf61GaiKeCITqA74oqNcFeHWXeMKD6nWKLwrqZUKgFEARoLbWsokBwCYGFIxxJDZWwXQA/YEB9I/FYa+diqCW2rOzF5F8bv0iV9bI4btetEl2kvUMw0fdbn6tuxHF5cs2Yfu+b8to6HjAwTms4uJatoatndc2+Q2yZudlYMi8H7WX5yQ1ObiGYP/5VQkR50qwb/u4+0Tg3fsSo0OYH793tG2bcHYPcdUlZB09hrzdtaB5uMHXCQ7etCmcWLew+5n3Gv0S6LE7bO+usNPtrgTPNpiGw7e/M98mw3MNuvEU22aMacu8EWE2K80u76QHHGlLj93Yfu3Km3YoU/f3qyrj1rVlr/FKReDlims3KcdcERsxUAQFFMH9iuB+MVIEAFZQOCD0AgAAkA8AnQEqMgAeAD5pKJBFpCKhmf5kAEAGhLYATpleY5/QUT50CMntgP1a9QH7Efrd7vP+A9TfkweiB7CPoAfsB6Uf/S/2XwPftx+2/tGf/+6x403pLcuvbclnuDoKs/BuuuTinqPcwfHt4MAoZM84Nxrv1GQIaF9DcfjC+miBzSXp4eSHQAD+6NBtG4trCunJmZQZtjtfhwB6EXP5CfIUSk/o4LA88XIqnduwV22ckUb/bCewjmnEZVsGW5O+F4kE7rPhk2DkxFl/tHdFWedPuxTOud8mT+cj/ToxANTEuanX7JOLUVxYTF3l5jl887icpHvDYjGLkqifVtF4pwACWgPhxmE6DxaAiNCkMG05pVhGaAn2z31x9a8DazQWvAUoAG+w3htx+r5/jZs/Lc8GdOPpB/HhnUM+ShQ2C2x/JsIor3/xtXU+2PF81FU8t1Xv9TeHzzefPZAKMINCm2+oV/M3fxX/WuvHnML+4g92XNZ2sLf/AnPj6H5SLKaaKCVLRVx2dPZwX+A4P//7Ibjujq769qHx+HdG9fd0DlL1Pd0DlezNm4sEpA9g6x5eAT6MJzGr6i7FO4ZFTZt6fo1CaXfmFnoU8asuaPpQaqbFzh4A25BAvsTW9I4X5bdvjr8mK0THMgmpzPMvjMWAkQaLlM9vPOa1iJjROKin/gEU8dWhTBXv7sfgo8dcuXvhyKeGMWjdN++JeFo8n5SkAVXdYKLapcDjtA/tkqd/+PilcZakXq1H/bEhOrBFXcIhcu9UR+59Yzlu1MOl+X6j21vDmLS2kjtlJ9OU3enlf4IFCMKFuscRJn9u0t47viZGl4HjW3CcZ4rCZ8w1Ru6wVaOvSzpS7GbAiWKpbwHs6CgL2HoF7GepRdhHxF0hYeno82jvSO7nGHTfl7d3j8/oURZJQTQKTQIiCcGxA+ixnV7KZ38u2R9cTT7QbzXWrG1jUuGtQX9EBe+8X5csH/wO///+YF8/unlIkMGUajBoejBovfbQAAAA",
  ],
  [
    "a palette WebP (four colours)",
    "image/webp",
    "UklGRmACAABXRUJQVlA4WAoAAAAgAAAALAAAEAAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDhMcgAAAC8sAAQAHzBbUzI18x94d2AVSbKTu3tOiBKwgKAoIUvAFP/ZyXuPXQ0R/Vfbtg2zuidnNOk1Aa5jn5yA615XH+B2bEMJuAsMaiQwqJHAoEYDgxrzDLnMeYZc5jxDLhPPkMt0Yo+wkz3CPvYIV7JHCP2bAg==",
  ],
];
const WEBP =
  "UklGRrYCAABXRUJQVlA4WAoAAAAgAAAAJwAAHQAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggyAAAANAGAJ0BKigAHgA+MRSHQqIhDVYCABABglmAJ0yhHkvmH4x8s/sf4AyZ/wDjhiNAfwAPBAK/gSJ1oilLcIJaAAD+93cWT62v7T9zcsY/6GxFyhksUgVv/h5rdMf/v066jz7AKAmcT/x/t3/H96YN4wf0z/vzWRzWH/pz6RBfW+bLuvvhToSguPvHowE7MUP4Rfjtr5LEojU5JYooxAg4yn//3gASbdaqlpaiuO/t0PHgYjX/r1RDeYSG2/+sYFoBkN/VTCFWTQAA";
IMAGE_FORMATS.push(["a lossy WebP", "image/webp", WEBP]);

const work = mkdtempSync(join(tmpdir(), "s3d-test-"));
after(() => rmSync(work, { recursive: true, force: true }));

type Result = { code: number | null; out: string };

/** Run a TypeScript entry point on this runtime. */
function run(args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Result {
  const r = spawnSync(process.execPath, args, {
    cwd: opts.cwd ?? ROOT,
    env: opts.env ?? process.env,
    encoding: "utf8",
    maxBuffer: 64 << 20,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error?.message ?? ""}` };
}

/** Generate a control's input folder; returns it. */
function control(name: string, dir = join(work, name)): string {
  const g = run([join(CONTROLS, `${name}.ts`), dir]);
  assert.equal(g.code, 0, `the ${name} generator failed:\n${g.out}`);
  return dir;
}

/** Build `input` into `<input>/out/c.pdf`. */
function build(input: string, extra: { env?: NodeJS.ProcessEnv } = {}) {
  const pdf = join(input, "out", "c.pdf");
  return { pdf, html: pdf.replace(/\.pdf$/, ".html"), ...run([MAIN, input, pdf], extra) };
}

function has(out: string, ...patterns: RegExp[]) {
  for (const p of patterns)
    assert.match(out, p, `expected ${p} in the build output:\n${tail(out)}`);
}
function hasNot(out: string, ...patterns: RegExp[]) {
  for (const p of patterns) assert.doesNotMatch(out, p, `did not expect ${p}:\n${tail(out)}`);
}
const tail = (s: string) => s.trim().split("\n").slice(-25).join("\n");

/**
 * The page count is LAYOUT, not content: it follows the platform's fonts (the 13 samples are 100
 * pages on Windows, 103 on GitHub's Ubuntu runner — measured 2026-10-28), so it is never pinned.
 * What holds everywhere: every report starts on its own page.
 */
function atLeastOnePagePerReport(out: string, reports: number) {
  const pages = Number(/^(\d+) pages,/m.exec(out)?.[1] ?? Number.NaN);
  assert.ok(pages >= reports, `${pages} page(s) for ${reports} report(s):\n${tail(out)}`);
}

// ── the committed samples ────────────────────────────────────────────────────

test("the 13 samples build, verify and PASS at their baseline", { timeout: TIMEOUT }, () => {
  const pdf = join(work, "samples", "c.pdf");
  const r = run([MAIN, SAMPLES, pdf]);
  assert.equal(r.code, 0, tail(r.out));
  has(
    r.out,
    /Compiling 13 report\(s\)/,
    /math:\s+2203 expressions, 0 failed/,
    /missing:\s+0 word\(s\), 0 number\(s\)/,
    /per-report: 13\/13 reports hold all their own words and numbers/,
    /graphics: 13 image paint\(s\), 13 expected; 13 diagram\(s\) checked, intact/,
    /latex:\s+0 surviving, 13\/13 reports, 0 blank page\(s\)/,
    /PASS: every source word and number present/,
  );
  atLeastOnePagePerReport(r.out, 13);
  assert.ok(existsSync(pdf), "no PDF");
});

// ── negative controls: each must FAIL, for its own reason ────────────────────

test("unknown delimiter: the guard refuses, no PDF", { timeout: TIMEOUT }, () => {
  const r = build(control("control-unknown-delimiter"));
  assert.equal(r.code, 1, tail(r.out));
  has(
    r.out,
    // "0 failed" while LaTeX survives: the point of the guard. 87, not 97, since 2026-11-06: the
    // fallback (no config) no longer has a bare `$` -- MathJax's own defaults do not either -- so
    // the sample's ten `$…$` expressions stay unrendered too, and the guard counts 270 commands.
    /math:\s+87 expressions, 0 failed/,
    /ERROR: unrendered mathematics reached the baked document/,
    /270 TeX command\(s\)/,
  );
  hasNot(r.out, /Verifying against the source reports/);
  assert.ok(!existsSync(r.pdf), "a PDF was written");
});

test("colliding {{..}} delimiters: the guard refuses, no PDF", { timeout: TIMEOUT }, () => {
  const r = build(control("control-custom-delimiters-colliding"));
  assert.equal(r.code, 1, tail(r.out));
  has(
    r.out,
    /delims:.*\{\{\.\.\}\}/,
    /ERROR: unrendered mathematics reached the baked document/,
    /205 TeX command\(s\)/,
  );
  assert.ok(!existsSync(r.pdf), "a PDF was written");
});

test("hidden content in one report: set-wide conservation fails", { timeout: TIMEOUT }, () => {
  // The build's temp folder is its own, so a build or suite running at the same time on this
  // machine cannot make this fail (it counted every compiled_reports_* in the shared temp
  // folder; 2026-11-07 review). Every name tmpdir() reads, on each platform.
  const temp = join(work, "own-temp");
  mkdirSync(temp, { recursive: true });
  const r = build(control("control-hidden-content"), {
    env: { ...process.env, TMP: temp, TEMP: temp, TMPDIR: temp },
  });
  assert.equal(r.code, 1, tail(r.out));
  // A failed verification still cleans up (it used to exit before the finally).
  assert.deepEqual(
    readdirSync(temp).filter((n) => n.startsWith("compiled_reports_")),
    [],
    "a failed build left its temp Chrome profile behind",
  );
  has(
    r.out,
    // Every token of the report is missing (it is hidden whole): 268 / 116 since 2026-11-10, when
    // single letters and `/ | ( ) *` count too (re-check 3, group A); 223 / 116 from 2026-11-08,
    // when words of two letters, symbols (the ASCII operators too) and whole number tokens are
    // counted and a short word keeps its case (class B; 171 / 114, then 214 / 116, 218 / 116).
    /missing:\s+268 word\(s\), 116 number\(s\)/,
    /1 blank page\(s\)/,
    /VERIFICATION FAILED/,
    /- content missing from the PDF/,
    /does not faithfully reproduce its sources/,
  );
});

test(
  "a row hidden in the 2nd of two copies: only the per-report check fails it",
  {
    timeout: TIMEOUT,
  },
  () => {
    const r = build(control("control-hidden-row-two-reports"));
    assert.equal(r.code, 1, tail(r.out));
    has(
      r.out,
      // The set-wide check alone still passes this — the intact copy supplies the tokens.
      /missing:\s+0 word\(s\), 0 number\(s\)/,
      /per-report: 1 of 2 report\(s\) missing their own content/,
      // Every token of the hidden row, each one occurrence short, since class B re-check 2 counts
      // occurrences (presence saw only the 6 words that appear in no other row); its operators
      // and its numbers' neighbours too since task 18 item 2 (24 words, 7 numbers before); its
      // single letters and `/ | ( ) *` since re-check 3 group A (26 words before).
      /b_report\.html: 31 word\(s\), 21 number\(s\) -- design \(3 of 4\), moment \(2 of 6\), of \(26 of 27\)/,
      /VERIFICATION FAILED/,
      /- content missing from its own report: b_report\.html/,
    );
    hasNot(r.out, /- content missing from the PDF/);
  },
);

// ── positive controls: each must PASS at its baseline ────────────────────────

test(
  "custom delimiters declared in the config render like the baseline",
  {
    timeout: TIMEOUT,
  },
  () => {
    const r = build(control("control-custom-delimiters"));
    assert.equal(r.code, 0, tail(r.out));
    has(
      r.out,
      /delims:.*@@\.\.@@.*%%\.\.%%/,
      /math:\s+169 expressions, 0 failed/,
      /per-report: 1\/1 reports/,
      /PASS: every source word and number present/,
    );
    atLeastOnePagePerReport(r.out, 1);
  },
);

test("a second report on $$..$$ renders, with no stray $ left", { timeout: TIMEOUT }, () => {
  const r = build(control("control-dollar-delimiters"));
  assert.equal(r.code, 0, tail(r.out));
  has(
    r.out,
    /math:\s+338 expressions, 0 failed/,
    /reports declare 2 different delimiter sets/,
    /per-report: 2\/2 reports/,
    /PASS: every source word and number present/,
  );
  const baked = readFileSync(r.html, "utf8");
  assert.equal((baked.match(/\$\$/g) ?? []).length, 0, "a $$ delimiter survived into the bake");
});

test(
  "expressions written with &lt; / &gt; render like the baseline",
  { timeout: TIMEOUT },
  async () => {
    const dir = control("control-math-entities");
    const r = build(dir);
    assert.equal(r.code, 0, tail(r.out));
    has(
      r.out,
      /math:\s+169 expressions, 0 failed/, // the custom-delimiters control's count: same report
      /per-report: 1\/1 reports/,
      /PASS: every source word and number present/,
    );
    // ...and renders EXACTLY like the baseline. The verification checks words and numbers, never a
    // relation symbol: a bake that swapped &lt; and &gt; printed every `λ < λp` as `λ > λp` and
    // still PASSED this test (2026-11-07 review, measured by inverting the bake's table).
    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    core.resetBakeState();
    const baseline: string = core.bakeBody(
      readFileSync(join(SAMPLES, "member_0_report.html"), "utf8"),
      "r0-",
    );
    const encoded: string = core.bakeBody(readFileSync(join(dir, "e_report.html"), "utf8"), "r0-");
    assert.ok(baseline.includes("mjx-c3C"), "the baseline has no < to compare");
    assert.equal(encoded, baseline, "the entity-written maths bakes differently from the baseline");
  },
);

test("SVG url(#id) references follow their renamed ids", { timeout: TIMEOUT }, () => {
  const r = build(control("control-svg-references"));
  assert.equal(r.code, 0, tail(r.out));
  has(r.out, /PASS: every source word and number present/);
  const baked = readFileSync(r.html, "utf8");
  for (const ref of ["url(#r0-ctl-grad)", "url(#r0-ctl-clip)", "url('#r0-ctl-grad')"]) {
    assert.ok(baked.includes(ref), `${ref} missing from the bake`);
  }
  assert.ok(baked.includes('id="r0-ctl-arrow"'), "the marker id was not renamed");
  assert.ok(/marker-end[:=]\s*"?url\(#r0-ctl-arrow\)/.test(baked), "marker-end not renamed");
  assert.ok(
    !/url\((?:['"]|&quot;)?#ctl-(grad|clip|arrow)/.test(baked),
    "a reference still names the old id",
  );
  assert.ok(baked.includes("url(#ctl-undefined)"), "a reference to no id was rewritten");
  // The entity-quoted form a browser writes when it saves a page.
  assert.ok(baked.includes("url(&quot;#r0-ctl-clip&quot;)"), "the &quot;-quoted url not renamed");
  // data-id is data: untouched, and not an id that steers other rewrites.
  assert.ok(baked.includes('data-id="ctl-grad"'), "data-id was rewritten");
  assert.ok(!baked.includes('data-id="r0-'), "data-id was namespaced");
  // Unquoted id and href, renamed together.
  assert.ok(/\bid=r0-ctl-bare\b/.test(baked) && /href=#r0-ctl-bare\b/.test(baked), "unquoted pair");
  // "id=" inside a title is text: untouched by the bake, and no id to the reference check.
  assert.ok(baked.includes('title="see id=ctl-t"'), "an attribute's text was read as an id");
  // Two unresolved, both already dangling in the source: ctl-undefined and ctl-t.
  has(r.out, /refs:\s+\d+ id reference\(s\), 2 unresolved, 0 broken by the bake/);
});

test("<style type=…> and media blocks are read like a bare <style>", { timeout: TIMEOUT }, () => {
  const r = build(control("control-style-attributes"));
  assert.equal(r.code, 0, tail(r.out));
  has(
    r.out,
    // The same report as custom delimiters: its stylesheet must be audited the same way.
    /audit:\s+1 loader\(s\) removed, 1 visibility gate\(s\) opened, 3 height:100% relaxed, 0 @page rule\(s\) superseded, 1 stray CSS token\(s\) cleaned/,
    /PASS: every source word and number present/,
  );
  hasNot(r.out, /could not be hoisted/);
  const baked = readFileSync(r.html, "utf8");
  assert.ok(
    baked.includes('font-family="&quot;Arial&quot;, sans-serif"'),
    "quoted value not escaped",
  );
  assert.ok(
    /@media print\s*\{[\s\S]*ctl-print-only/.test(baked),
    "the media block lost its condition",
  );
  assert.ok(!/<svg\b(?:(?!<\/svg>)[\s\S])*<style/i.test(baked), "the SVG <style> was not hoisted");
});

// ── output paths: never drop or overwrite a source report ────────────────────

test(
  "an output named like a report, in another folder, drops nothing",
  { timeout: TIMEOUT },
  () => {
    const input = control("control-custom-delimiters", join(work, "named-like-report"));
    // The report is d_report.html; the baked HTML will be out/d_report.html.
    const r = run([MAIN, input, join(input, "out", "d_report.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    has(r.out, /Compiling 1 report\(s\)/, /per-report: 1\/1 reports/);
    hasNot(r.out, /skipped:/);
  },
);

test("an output that would overwrite a source report is refused", { timeout: TIMEOUT }, () => {
  const input = control("control-custom-delimiters", join(work, "overwrite"));
  const report = join(input, "d_report.html");
  const original = readFileSync(report, "utf8");
  // As the PDF's name (the baked HTML lands on the report), and as the PDF itself. Another
  // case is the same file only where the filesystem folds case (Windows, by default).
  const outs = ["d_report.pdf", "d_report.html"];
  if (process.platform === "win32") outs.push("D_REPORT.pdf");
  for (const out of outs) {
    const r = run([MAIN, input, join(input, out)]);
    assert.equal(r.code, 1, `${out}:\n${tail(r.out)}`);
    // A .html output is refused before anything else since 2026-11-06: only a .pdf is an output.
    has(
      r.out,
      out.endsWith(".html")
        ? /The output must be a \.pdf file/
        : /The output would overwrite a source report/,
    );
    hasNot(r.out, /Compiling/);
    assert.equal(readFileSync(report, "utf8"), original, `${out} changed the source report`);
  }
});

test("a previous run's baked document in the input folder is skipped", { timeout: TIMEOUT }, () => {
  const input = control("control-custom-delimiters", join(work, "rerun"));
  const pdf = join(input, "c.pdf");
  assert.equal(run([MAIN, input, pdf]).code, 0, "the first run failed");
  const r = run([MAIN, input, pdf]);
  assert.equal(r.code, 0, tail(r.out));
  has(r.out, /Compiling 1 report\(s\)/, /skipped:\s+1 tool-owned/, /per-report: 1\/1 reports/);

  // A different output name must not compile the first run's bake as a "report" either --
  // the copy would sit on both sides of the verification and pass.
  const other = run([MAIN, input, join(input, "other.pdf")]);
  assert.equal(other.code, 0, tail(other.out));
  has(
    other.out,
    /Compiling 1 report\(s\)/,
    /skipped:\s+1 tool-owned/,
    /c\.html \(a previous bake\)/,
    /per-report: 1\/1 reports/,
  );
});

test(
  "an output reaching the input folder through a link is still refused",
  { timeout: TIMEOUT },
  () => {
    const input = control("control-custom-delimiters", join(work, "linked"));
    // A junction on Windows (no privilege needed), a directory symlink elsewhere.
    const alias = join(work, "linked-alias");
    symlinkSync(input, alias, "junction");
    const report = join(input, "d_report.html");
    const original = readFileSync(report, "utf8");
    const r = run([MAIN, input, join(alias, "d_report.pdf")]);
    assert.equal(r.code, 1, tail(r.out));
    has(r.out, /The output would overwrite a source report/);
    assert.equal(readFileSync(report, "utf8"), original, "the source report changed");
  },
);

// ── the CLI's own failure paths ──────────────────────────────────────────────

test("--help names every environment variable the CLI reads", () => {
  // A setting a user can only learn from an error message is not documented. main.ts's own
  // rt.env("…") reads are the list, so a new one cannot be added without saying so here.
  const vars = [
    ...new Set(
      [...readFileSync(MAIN, "utf8").matchAll(/rt\.env\("([A-Z0-9_]+)"\)/g)]
        .map((m) => m[1])
        .filter((v) => !v.startsWith("S3D_FONT_")), // test hooks, deliberately unadvertised
    ),
  ];
  assert.ok(vars.includes("S3D_CHROME_NO_SANDBOX"), `the scan found ${vars.join(", ")}`);
  const help = run([MAIN, "--help"]);
  assert.equal(help.code, 0, help.out);
  for (const v of vars) assert.ok(help.out.includes(v), `--help does not mention ${v}`);
  // CHROME_PATH is read by the runtime adapter, not main.ts; it is documented all the same.
  assert.ok(help.out.includes("CHROME_PATH"), "--help does not mention CHROME_PATH");
});

test("an unknown flag is rejected", { timeout: TIMEOUT }, () => {
  const r = run([MAIN, "--no-optimise"]);
  assert.equal(r.code, 1, tail(r.out));
  has(r.out, /Unknown option\(s\): --no-optimise/, /Supported: .*--no-optimize/);
  hasNot(r.out, /Compiling/);
});

test("an empty path argument is rejected, not read as the working directory", () => {
  // `s3d-reportcompiler "$DIR" out.pdf` with DIR unset. Run from a folder WITH a report, so the old
  // behaviour (compile what is here) would show as a build.
  const dir = control("control-custom-delimiters", join(work, "empty-arg"));
  for (const args of [
    ["", join(dir, "out", "c.pdf")],
    [dir, " "],
  ]) {
    const r = run([MAIN, ...args], { cwd: dir });
    assert.equal(r.code, 1, tail(r.out));
    has(r.out, /An empty path argument was given/);
    hasNot(r.out, /Compiling/);
  }
});

test("a third positional argument is rejected, not ignored", { timeout: TIMEOUT }, () => {
  // An unquoted output path with a space: before, "C:\My" became the PDF and the rest vanished.
  const r = run([MAIN, "reports", "C:\\My", "Docs\\out.pdf"]);
  assert.equal(r.code, 1, tail(r.out));
  has(r.out, /Too many arguments \(3\)/, /Docs\\out\.pdf/, /quoted as ONE argument/);
  hasNot(r.out, /Compiling/, /No such folder/);
});

test(
  "a previous PDF that cannot be removed stops the build, never read back as new",
  {
    timeout: TIMEOUT,
    // Root ignores permissions, so the POSIX lock below cannot hold: SKIPPED, visibly. It used to
    // `return` -- and report a PASS that had tested nothing (2026-11-06 review).
    skip:
      process.platform !== "win32" && process.getuid?.() === 0
        ? "running as root: a read-only folder cannot stop root, so the lock cannot be set up"
        : false,
  },
  async () => {
    const input = control("control-custom-delimiters", join(work, "locked"));
    const out = join(input, "out");
    mkdirSync(out, { recursive: true });
    const pdf = join(out, "c.pdf");
    // A REAL previous PDF: read back, it parses, so only the guard can stop it passing.
    const { PDFDocument } = await import("pdf-lib");
    const old = await PDFDocument.create();
    old.addPage();
    writeFileSync(pdf, await old.save());
    const before = readFileSync(pdf);

    const release = await lockAgainstRemoval(pdf);
    try {
      // This runtime as "Chrome", as in the stale-PDF test below: it writes no PDF. With
      // --no-optimize --no-verify nothing else would notice the old file being read back.
      const r = run([MAIN, input, pdf, "--no-optimize", "--no-verify"], {
        env: { ...process.env, CHROME_PATH: process.execPath },
      });
      assert.equal(r.code, 1, tail(r.out));
      has(r.out, /Could not remove the previous PDF/, /open in a PDF viewer/);
      hasNot(r.out, /^Created /m, /Chrome produced no PDF/);
    } finally {
      await release();
    }
    assert.deepEqual(readFileSync(pdf), before, "the previous PDF changed");
  },
);

/**
 * Make `file` impossible to remove until the returned function is called: a PDF viewer's lock on
 * Windows (others may read it, not write or delete it), a read-only folder on POSIX (not as root).
 */
async function lockAgainstRemoval(file: string): Promise<() => Promise<void>> {
  if (process.platform === "win32") {
    const holder = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "$f=[IO.File]::Open($env:S3D_LOCK,'Open','Read','Read'); 'locked'; " +
          "[Console]::In.ReadLine() | Out-Null; $f.Close()",
      ],
      { env: { ...process.env, S3D_LOCK: file }, stdio: ["pipe", "pipe", "inherit"] },
    );
    await new Promise<void>((resolve, reject) => {
      holder.stdout.on("data", (d) => String(d).includes("locked") && resolve());
      holder.on("exit", (c) => reject(new Error(`the lock holder exited (${c})`)));
    });
    return () =>
      new Promise((r) => {
        holder.on("close", () => r());
        holder.stdin.end("\n");
      });
  }
  const dir = dirname(file);
  chmodSync(dir, 0o555);
  return () => {
    chmodSync(dir, 0o755);
    return Promise.resolve();
  };
}

test("a render that writes nothing does not pass off a stale PDF", { timeout: TIMEOUT }, () => {
  const input = control("control-custom-delimiters", join(work, "stale"));
  const stale = join(input, "out", "c.pdf");
  mkdirSync(join(input, "out"), { recursive: true });
  writeFileSync(stale, "%PDF-1.7 stale");
  // This runtime as "Chrome". It does not "reject Chrome's flags" (an earlier comment said so):
  // Bun and Node ignore them, then fail to open the file:// URL given as their entry point, and
  // exit without writing a PDF -- which is the only thing this test needs from it.
  const r = build(input, { env: { ...process.env, CHROME_PATH: process.execPath } });
  assert.notEqual(r.code, 0, tail(r.out));
  has(r.out, /Chrome produced no PDF/);
  hasNot(r.out, /^Created /m, /PASS/);
  assert.ok(!existsSync(stale), "the stale PDF is still there");
});

test(
  "relative input and output paths still produce the PDF and HTML (bug #22)",
  {
    timeout: TIMEOUT,
  },
  () => {
    const dir = join(work, "relative");
    control("control-custom-delimiters", join(dir, "reports"));
    const r = run([MAIN, "reports", "out/custom-name.pdf"], { cwd: dir });
    assert.equal(r.code, 0, tail(r.out));
    assert.ok(existsSync(join(dir, "out", "custom-name.pdf")), "no out/custom-name.pdf");
    assert.ok(existsSync(join(dir, "out", "custom-name.html")), "no out/custom-name.html");
  },
);

// ── the sample sanitizer's residue check ─────────────────────────────────────

function sanitizerInput(name: string, leak: boolean): string {
  const dir = join(work, name);
  const src = join(dir, "local", "HTMLFilesToBeCompiled");
  mkdirSync(src, { recursive: true });
  // The sample is already sanitized: its fields hold the very placeholders the sanitizer writes,
  // which would read as leaks. Plant invented values in all three instead.
  let html = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
  for (const [placeholder, value] of [
    ["Example Structure", "Zorblax Quarry"],
    ["Example Engineer", "Quentin Vardle"],
    ["Sample report — synthetic project metadata", "Kestrel Brumby"],
  ]) {
    const next = html.replace(`]${placeholder}<br`, `]${value}<br`);
    assert.notEqual(next, html, `could not plant ${value} in the sample`);
    html = next;
  }
  html = leak ? html.replace(/(MEMBER\s*#?\s*\d+\s*DESIGN\s*REPORT)/i, "$1 Zorblax") : html;
  if (leak) assert.match(html, /REPORT Zorblax/i, "could not plant the leak");
  writeFileSync(join(src, "x_report.html"), html);
  return dir;
}

test(
  "the sanitizer passes a report whose project name is only in its field",
  {
    timeout: TIMEOUT,
  },
  () => {
    const r = run([join(ROOT, "scripts", "sanitize-report.ts"), "--check", "x_report.html"], {
      cwd: sanitizerInput("sanitize-clean", false),
    });
    assert.equal(r.code, 0, r.out);
    has(r.out, /✓ x_report\.html: would remove 3 field value\(s\); 6 token\(s\) verified absent/);
    // Counted, never printed: the values are the client's data (2026-11-07 review).
    hasNot(r.out, /Zorblax|Vardle|Brumby/);
  },
);

test(
  "the sanitizer fails a project name that also appears outside its field",
  {
    timeout: TIMEOUT,
  },
  () => {
    const r = run([join(ROOT, "scripts", "sanitize-report.ts"), "--check", "x_report.html"], {
      cwd: sanitizerInput("sanitize-leak", true),
    });
    assert.equal(r.code, 1, r.out);
    has(r.out, /❌ x_report\.html: 1 removed term\(s\) still present elsewhere/);
    hasNot(r.out, /Zorblax/);
  },
);

test("the sanitizer refuses a filled field it does not scrub, and short values", () => {
  const sanitize = (dir: string) =>
    run([join(ROOT, "scripts", "sanitize-report.ts"), "--check", "x_report.html"], { cwd: dir });
  const reportOf = (dir: string) => join(dir, "local", "HTMLFilesToBeCompiled", "x_report.html");
  const edit = (dir: string, from: string | RegExp, to: string) => {
    const html = readFileSync(reportOf(dir), "utf8");
    const next = html.replace(from, to);
    assert.notEqual(next, html, `could not plant ${to}`);
    writeFileSync(reportOf(dir), next);
  };

  // Company, Project ID and Client are empty in every real report, so nothing scrubbed them --
  // and the residue check looks only for the values it removed. Filled, the file passed with ✓.
  for (const label of ["Company", "Project ID", "Client"]) {
    const dir = sanitizerInput(`sanitize-${label.replace(/\W/g, "")}`, false);
    edit(
      dir,
      new RegExp(`(${label}:\\s*\\[mathin\\]\\\\text\\{[^}]*\\}\\[mathin\\])<br`),
      "$1Brightwater Holdings<br",
    );
    const r = sanitize(dir);
    assert.equal(r.code, 1, `${label}:\n${r.out}`);
    has(r.out, new RegExp(`field\\(s\\) "${label}:" hold a value this script does not scrub`));
  }

  // A designer written as initials: two letters used to be below the residue check's floor, so
  // the same initials elsewhere in the document survived unseen.
  const initials = sanitizerInput("sanitize-initials", false);
  edit(initials, "]Quentin Vardle<br", "]QV<br");
  edit(initials, /(MEMBER\s*#?\s*\d+\s*DESIGN\s*REPORT)/i, "$1 checked QV");
  const qv = sanitize(initials);
  assert.equal(qv.code, 1, qv.out);
  has(qv.out, /1 removed term\(s\) still present elsewhere/);

  // A name in non-Latin letters: no ASCII word to look for, so nothing was checked.
  const greek = sanitizerInput("sanitize-greek", false);
  edit(greek, "]Quentin Vardle<br", "]Ζωρμπλαξ<br");
  edit(greek, /(MEMBER\s*#?\s*\d+\s*DESIGN\s*REPORT)/i, "$1 Ζωρμπλαξ");
  const gr = sanitize(greek);
  assert.equal(gr.code, 1, gr.out);
  has(gr.out, /still present elsewhere/);

  // Review 3 (2026-11-07). The residue check reads entities on both sides: a name written as
  // references was blanked to nothing to look for, and one spelled with an entity elsewhere
  // (`M&uuml;ller` in the title) did not match the field's "Müller". Both passed with ✓.
  const refsOnly = sanitizerInput("sanitize-refs", false);
  edit(refsOnly, "]Quentin Vardle<br", "]&#26472;&#20255;<br");
  edit(refsOnly, /<title>/i, "<title>&#26472;&#20255; ");
  const ro = sanitize(refsOnly);
  assert.equal(ro.code, 1, ro.out);
  has(ro.out, /1 removed term\(s\) still present elsewhere/);
  const spelled = sanitizerInput("sanitize-spelled", false);
  edit(spelled, "]Quentin Vardle<br", "]Müller<br");
  edit(spelled, /<title>/i, "<title>M&uuml;ller ");
  const sp = sanitize(spelled);
  assert.equal(sp.code, 1, sp.out);
  has(sp.out, /1 removed term\(s\) still present elsewhere/);
  //   ...and every row of the block is one the guard can read: a filled Company in bold, or
  //   without the spacer beside rows that have it, was never looked at.
  for (const [what, row] of [
    ["bold", "<b>Company</b>: Brightwater Holdings"],
    ["no spacer", "Company: Brightwater Holdings"],
  ]) {
    const dir = sanitizerInput(`sanitize-shape-${what.replace(/\W/g, "")}`, false);
    edit(dir, /Company:\s*\[mathin\]\\text\{[^}]*\}\[mathin\]<br/, `${row}<br`);
    const r = sanitize(dir);
    assert.equal(r.code, 1, `${what}:\n${r.out}`);
    has(r.out, /not in the template's layout/);
    hasNot(r.out, /Brightwater/);
  }
  //   Review 4: row by row, not label by label -- a second Client row in other markup, a Client
  //   whose first line is blank, and a line with no colon all passed with ✓.
  for (const [what, from, to] of [
    [
      "second row",
      /(Company:\s*\[mathin\]\\text\{[^}]*\}\[mathin\]<br)/,
      "$1><b>Client</b>: Brightwater Holdings<br",
    ],
    [
      "blank first line",
      /(Client:\s*\[mathin\]\\text\{[^}]*\}\[mathin\])<br/,
      "$1<br>Brightwater Holdings<br",
    ],
    [
      "no colon",
      /(Company:\s*\[mathin\]\\text\{[^}]*\}\[mathin\]<br)/,
      "$1>Brightwater Holdings<br",
    ],
  ] as const) {
    const dir = sanitizerInput(`sanitize-row-${what.replace(/\W/g, "")}`, false);
    edit(dir, from, to);
    const r = sanitize(dir);
    assert.equal(r.code, 1, `${what}:\n${r.out}`);
    has(r.out, /not in the template's layout/);
    hasNot(r.out, /Brightwater/);
  }
  //   ...and the residue check reads a legacy entity with no ";" and a decomposed letter.
  for (const [what, title] of [
    ["legacy entity", "<title>M&uumlller "],
    ["decomposed", "<title>Müller "],
  ] as const) {
    const dir = sanitizerInput(`sanitize-${what.replace(/\W/g, "")}`, false);
    edit(dir, "]Quentin Vardle<br", "]Müller<br");
    edit(dir, /<title>/i, title);
    const r = sanitize(dir);
    assert.equal(r.code, 1, `${what}:\n${r.out}`);
    has(r.out, /1 removed term\(s\) still present elsewhere/);
  }
  //   Review 5. The block must hold every field row: an empty `<div></div>` after the heading made
  //   it empty, the row check read nothing, and a filled Client row passed with ✅.
  const emptied = sanitizerInput("sanitize-emptied-block", false);
  edit(emptied, /(Project details\s*<\/h[1-6]>)/i, "$1<div></div>");
  edit(
    emptied,
    /(Company:\s*\[mathin\]\\text\{[^}]*\}\[mathin\]<br)/,
    "$1><b>Client</b>: Brightwater Holdings<br",
  );
  const em = sanitize(emptied);
  assert.equal(em.code, 1, em.out);
  has(em.out, /the project-details block holds 0 of the file's \d+ field row\(s\)/);
  hasNot(em.out, /Brightwater|✅|✓/);
  //   ...and the residue check reads text: a soft hyphen, a zero-width space and a tag inside the
  //   name hid it, and so did the name inside a longer word.
  for (const [what, title] of [
    ["soft hyphen", "<title>Zor&shy;blax "],
    ["zero width", "<title>Zorb&#8203;lax "],
    ["tag inside", "<title>Zor<b></b>blax "],
    ["inside a word", "<title>ZorblaxQuarry_member0 "],
  ] as const) {
    const dir = sanitizerInput(`sanitize-r5-${what.replace(/\W/g, "")}`, false);
    edit(dir, /<title>/i, title);
    const r = sanitize(dir);
    assert.equal(r.code, 1, `${what}:\n${r.out}`);
    has(r.out, /removed term\(s\) still present elsewhere/);
    hasNot(r.out, /Zorblax/);
  }

  // A template without the [mathin] spacer: the scrub still works there, but the field guard read
  // only the spacer layout, saw no row at all, and passed a filled Company with ✓.
  const bare = sanitizerInput("sanitize-nospacer", false);
  edit(bare, /\[mathin\]\\text\{ {2}\}\[mathin\]/g, "");
  edit(bare, /(Company:\s*)<br/, "$1Brightwater Holdings<br");
  const ns = sanitize(bare);
  assert.equal(ns.code, 1, ns.out);
  has(ns.out, /cannot read the project-details layout/);

  // A value with no word of two characters cannot be verified gone at all: refused.
  const single = sanitizerInput("sanitize-single", false);
  edit(single, "]Quentin Vardle<br", "]Q<br");
  const one = sanitize(single);
  assert.equal(one.code, 1, one.out);
  has(one.out, /1 removed value\(s\) too short to verify absent/);

  // Notes split by <br> (client / job number / scope) are scrubbed WHOLE, to the next field row
  // -- a line that merely looks like a label ("Ref: 4471") included. They used to be cut at the
  // first <br>, and the rest passed unseen (group D, 2026-11-06).
  const notes = sanitizerInput("sanitize-notes", false);
  edit(notes, "]Kestrel Brumby<br", "]Kestrel Brumby<br>Ref: QX4471<br>Wharfton warehouse<br");
  const sn = run([join(ROOT, "scripts", "sanitize-report.ts"), "x_report.html"], { cwd: notes });
  assert.equal(sn.code, 0, sn.out);
  const written = readFileSync(
    join(notes, "tests", "HTMLFilesToBeCompiled", "x_report.html"),
    "utf8",
  );
  for (const leak of ["QX4471", "Wharfton", "Kestrel"]) {
    assert.ok(!written.includes(leak), `"${leak}" survived the sanitizer`);
  }
  assert.match(written, /Project Units:/, "the next field went with the notes");

  // Review 2 (2026-11-06). A field the scrub cannot find refuses the WHOLE FILE: the notes as the
  // last row, nothing after them, used to skip that field and write the file with the notes in it.
  const last = sanitizerInput("sanitize-last-row", false);
  const lastHtml = readFileSync(reportOf(last), "utf8");
  writeFileSync(reportOf(last), lastHtml.slice(0, lastHtml.indexOf("]Kestrel Brumby<br") + 18));
  const lr = run([join(ROOT, "scripts", "sanitize-report.ts"), "x_report.html"], { cwd: last });
  assert.equal(lr.code, 1, lr.out);
  has(lr.out, /no "Project Notes:" field found/);
  hasNot(lr.out, /✅/);
  assert.ok(
    !existsSync(join(last, "tests", "HTMLFilesToBeCompiled", "x_report.html")),
    "a file with an unscrubbed field was written",
  );

  // Only the REAL row is scrubbed: a "Designer:" line above the block, without the template's
  // spacer, was rewritten instead and the real designer passed with ✓.
  const decoy = sanitizerInput("sanitize-decoy", false);
  edit(decoy, /<body([^>]*)>/i, "<body$1><p>Designer: per contract</p>");
  const dr = run([join(ROOT, "scripts", "sanitize-report.ts"), "x_report.html"], { cwd: decoy });
  assert.equal(dr.code, 0, dr.out);
  const decoyOut = readFileSync(
    join(decoy, "tests", "HTMLFilesToBeCompiled", "x_report.html"),
    "utf8",
  );
  assert.ok(!decoyOut.includes("Quentin Vardle"), "the real designer survived");
  assert.ok(decoyOut.includes("Designer: per contract"), "the decoy line was rewritten");

  // The guard reads every label shape: digits and punctuation (`Job No.:`, `Client #:`) were
  // never seen, and a filled one passed with ✓.
  for (const label of ["Job No.", "Client #", "Ref 2"]) {
    const dir = sanitizerInput(`sanitize-label-${label.replace(/\W/g, "")}`, false);
    edit(
      dir,
      "]Quentin Vardle<br",
      `]Quentin Vardle<br>${label}: [mathin]\\text{  }[mathin]JN-5521<br`,
    );
    const r = sanitize(dir);
    assert.equal(r.code, 1, `${label}:\n${r.out}`);
    has(r.out, /hold a value this script does not scrub/);
  }
});

test("every committed sample holds the sanitizer's placeholders, and nothing else", () => {
  // The sanitizer checks what it writes; nothing checked what is COMMITTED. A real report copied
  // into tests/ by hand (the thing CLAUDE.md warns against) built, passed CI and was pushed
  // (2026-11-07 review). Every row of every sample's Project-details block is accounted for:
  // the three scrubbed fields hold the placeholders, Date and Project Units are kept, the rest
  // are empty -- and a row this cannot read is a failure, not a skip.
  const expected: Record<string, string | null> = {
    "project name": "Example Structure",
    designer: "Example Engineer",
    "project notes": "Sample report — synthetic project metadata",
    date: null, // kept verbatim
    "project units": null,
  };
  const samples = readdirSync(SAMPLES).filter((n) => n.endsWith(".html"));
  assert.equal(samples.length, 13, "the sample count changed: re-check this test");
  for (const name of samples) {
    const html = readFileSync(join(SAMPLES, name), "utf8");
    const head = /<h3>Project details<\/h3>/i.exec(html);
    assert.ok(head, `${name}: no Project details block`);
    const from = head.index + head[0].length;
    const block = html.slice(from, html.indexOf("</td>", from));
    const rows = block.split(/<br\s*\/?>/i).filter((r) => r.trim() !== "");
    const seen = new Set<string>();
    // A failure names the file and the row's NUMBER only: a sample that is real client data must
    // not put its client in the terminal or the CI log (review 4) -- so no row text, no label, and
    // no assert.equal, whose message shows the actual value.
    rows.forEach((row, i) => {
      const m = /^\s*([^:<>\n]{1,60}):\s*\[mathin\]\\text\{[^}]*\}\[mathin\]([\s\S]*)$/.exec(row);
      assert.ok(m, `${name}: row ${i + 1} is one the check cannot read`);
      const label = m[1].trim().toLowerCase();
      assert.ok(!seen.has(label), `${name}: row ${i + 1} repeats a label`);
      seen.add(label);
      const want = label in expected ? expected[label] : "";
      assert.ok(want === null || m[2].trim() === want, `${name}: row ${i + 1} holds a value`);
    });
    for (const label of Object.keys(expected))
      assert.ok(seen.has(label), `${name}: no ${label} row`);
  }
});

// ── the transcript redactor ──────────────────────────────────────────────────

test("review 3, group C: the redactor takes every spelling of a private path and address", () => {
  const redact = join(ROOT, "tests", "controls", "redact-paths.ts");
  // Invented names only; each line is "x <the private thing> y", and only "x" and "y" may stay.
  const cases: Record<string, [string, RegExp]> = {
    tilde: ["~\\Documents\\Acme Steel\\job41.html", /Acme|job41/],
    userprofile: ["%USERPROFILE%\\OneDrive - Brumby Engineering\\Jobs\\x.html", /Brumby|Jobs/],
    psEnv: ["$env:USERPROFILE\\Documents\\acme-steel\\x.html", /acme/],
    psHome: ["$HOME\\Documents\\acme-steel\\x.html", /acme/],
    noDrive: ["\\Users\\qwertyu\\Documents\\acme-steel\\x.html", /qwertyu|acme/],
    fileHost: ["file://fileserver7/jobs/job-41/report.html", /fileserver7|job-41/],
    filePosix: ["file:///srv/clients/acme-steel/report.html", /clients|acme/],
    vscodeLink: ["[main.ts](file:///d%3A/Work/acme-steel/main.ts)", /Work|acme/],
    vscodeUri: ["vscode://file/d%3A/Work/acme-steel/main.ts", /Work|acme/],
    jsonPosix: ['"\\/srv\\/clients\\/acme-steel\\/r.html"', /clients|acme/],
    percent: ["C%3A%5CUsers%5Cqwertyu%5CDocuments%5Cacme%5Cx.html", /qwertyu|acme/],
    fullwidthAt: ["kestrel＠brumby-mail.org", /kestrel|brumby/],
    idnDomain: ["kestrel@brümby-mail.org", /kestrel|brümby/],
    quotedLocal: ['"kestrel brumby"@brumby-mail.org', /kestrel|brumby/],
    // Review 4: a quoted path whose last folder name holds a space, a network URI or an IP path,
    // a clipped address and an address literal.
    spacedLast: ['cd "D:\\Jobs\\Acme Steel"', /Acme|Steel/],
    spacedHome: ['"C:\\Users\\qwertyu\\OneDrive - Acme Ltd"', /qwertyu|Acme/],
    spacedJson: ['"D:\\\\Jobs\\\\Acme Steel\\"', /Acme|Steel/],
    spacedUnc: ['"\\\\fileserver7\\Acme Jobs"', /fileserver7|Acme/],
    spacedPosix: ["'/home/qwertyu/Acme Jobs'", /qwertyu|Acme/],
    smb: ["smb://fileserver7/jobs/acme-steel", /fileserver7|acme/],
    afp: ["afp://nas7.local/Acme", /nas7|Acme/],
    ipShare: ["//192.168.1.5/jobs/acme-steel", /192\.168|acme/],
    clipped: ["kestrel.brumby@brumby-mail.o", /kestrel|brumby/],
    literal: ["bob@[192.168.1.1]", /bob|192/],
    // Review 5: an apostrophe in a name; quoted paths of every kind (any POSIX root, a scheme, a
    // shell's home, curly quotes); two spaces; a spaced username at the end; addresses clipped
    // anywhere, dot-less or double-encoded; an intranet host.
    apostrophe: ["D:\\Jobs\\O'Brennick Steel\\calc.html", /Brennick|Steel/],
    apostropheQuoted: ['"D:\\Jobs\\O\'Brennick Steel"', /Brennick|Steel/],
    anyRoot: ['"/data/jobs/Zorblax Quarry"', /Zorblax|Quarry/],
    fileScheme: ['"file:///D:/Jobs/Zorblax Quarry"', /Zorblax|Quarry/],
    tildeQuoted: ['"~/Jobs/Zorblax Quarry"', /Zorblax|Quarry/],
    envQuoted: ['"%USERPROFILE%\\Jobs\\Zorblax Quarry"', /Zorblax|Quarry/],
    curly: ["“D:\\Jobs\\Zorblax Quarry”", /Zorblax|Quarry/],
    twoSpaces: ["D:\\Jobs\\Zorblax  Quarry\\calc.html", /Zorblax|Quarry/],
    spacedUserEnd: ["C:\\Users\\Kestrel Brumby", /Kestrel|Brumby/],
    clippedBeforeDot: ["kestrel.brumby@brumby-m", /kestrel|brumby/],
    clippedAtAt: ["kestrel.brumby@", /kestrel|brumby/],
    dotless: ["kestrel.brumby@brumbymail", /kestrel|brumby/],
    doubleEncoded: ["kestrel.brumby%2540brumby-mail.org", /kestrel|brumby/],
    intranet: ["//fileserver7.corp/jobs/zorblax", /fileserver7|zorblax/],
  };
  for (const [name, [line, secret]] of Object.entries(cases)) {
    const file = join(work, `redact-${name}.md`);
    writeFileSync(file, `x ${line} y\n`);
    const r = run([redact, file, "--user=zorblaxnobody"]);
    const after = readFileSync(file, "utf8");
    assert.equal(r.code, 0, `${name}: ${r.out}`);
    assert.doesNotMatch(after, secret, `${name}: survived as ${JSON.stringify(after)}`);
    assert.match(
      after,
      /^x .* y\n$/,
      `${name}: prose around it was lost: ${JSON.stringify(after)}`,
    );
  }
  //   ...and no more than the path: the prose after a home folder, a code span's closing "`" and
  //   a sentence's comma stay (review 4: the username ran across spaces to the end of the line).
  for (const [line, kept] of [
    ["C:\\Users\\qwertyu and then the rest", " and then the rest"],
    ["see `D:\\Jobs\\job41` then", "` then"],
    ["in D:\\Jobs\\job41, then", ", then"],
    // Review 5: a later file name or drive on the line no longer pulls the prose in.
    ["copied D:\\tmp\\a to the folder and opened README.md", " to the folder and opened README.md"],
    ["copy C:\\Users\\qwertyu to D:\\backup now", " to "],
    ["from D:\\a and then E:\\b", " and then "],
    // ...and a version or an action ref is not an address.
    ["react@18.3.1 and actions/checkout@v5", "react@18.3.1 and actions/checkout@v5"],
  ]) {
    const file = join(work, "redact-prose.md");
    writeFileSync(file, `${line}\n`);
    const r = run([redact, file, "--user=zorblaxnobody"]);
    assert.equal(r.code, 0, r.out);
    assert.ok(readFileSync(file, "utf8").includes(kept), `${line}: "${kept}" was redacted`);
  }
  //   An unquoted path ending in a spaced, lowercase folder name: taken whole when the same file
  //   shows where the name ends (quoted, or with a file below it), or when that folder EXISTS on
  //   this machine -- the redactor runs where the transcript was made (owner, 2026-11-08: "fix the
  //   last item noted"). Prose after a path whose words name no folder stays.
  for (const [what, text, secret] of [
    ["quoted elsewhere", 'cd "D:\\Jobs\\acme steel"\nthen D:\\Jobs\\acme steel\n', /acme|steel/],
    [
      "a file below it",
      "D:\\Jobs\\acme steel\\calc.html\nand D:\\Jobs\\acme steel\n",
      /acme|steel/,
    ],
    [
      "a spaced username",
      "C:\\Users\\kestrel brumby\\x.txt\nwhoami C:\\Users\\kestrel brumby\n",
      /kestrel|brumby/,
    ],
  ] as const) {
    const file = join(work, "redact-learned.md");
    writeFileSync(file, text);
    const r = run([redact, file, "--user=zorblaxnobody"]);
    assert.equal(r.code, 0, `${what}: ${r.out}`);
    assert.doesNotMatch(readFileSync(file, "utf8"), secret, `${what}: left part of the name`);
  }
  const onDiskDir = join(work, "redact-disk");
  mkdirSync(join(onDiskDir, "acme steel"), { recursive: true });
  const once = join(work, "redact-once.md");
  const sep = process.platform === "win32" ? "\\" : "/";
  writeFileSync(once, `ls ${onDiskDir}${sep}acme steel\nand ${onDiskDir}${sep}job41 today\n`);
  const o = run([redact, once, "--user=zorblaxnobody"]);
  const onceText = readFileSync(once, "utf8");
  assert.doesNotMatch(onceText, /steel/, `a folder on disk, named once, left a word:\n${o.out}`);
  assert.match(onceText, /today/, "prose after a path was taken as a folder name");
  //   A username that survives is reported by LINE, not with the 70 characters around it, which
  //   were the very text it protects (review 5).
  const left = join(work, "redact-left.md");
  writeFileSync(left, "first line\nzorblaxnobody met Kestrel Brumby of Wharfton Quarry\n");
  const r = run([redact, left, "--user=zorblaxnobody", "--check"]);
  assert.equal(r.code, 1, r.out);
  has(r.out, /remaining at line\(s\): 2/);
  hasNot(r.out, /Kestrel|Wharfton/);
});

test("the redactor removes checkout, drive and slug paths, and fails on a residue", () => {
  const redact = join(ROOT, "tests", "controls", "redact-paths.ts");
  // Built from this checkout's real location at run time, so the file names no path. Runs on
  // Windows (a drive checkout) and on Linux CI (a POSIX one) -- both must come out clean.
  const root = ROOT.replace(/[\\/]+$/, "");
  const slug = root.replace(/[:\\/]/g, "-");
  const file = join(work, "transcript.md");
  const lines = [
    `read ${root}\\main.ts`,
    `json ${root.replace(/\\/g, "\\\\")}\\\\src\\\\report_core.ts`,
    `slash ${root.replace(/\\/g, "/")}/cmem/INDEX.md`,
    "home C:\\Users\\zorblax\\AppData\\Local\\Temp\\x.txt",
    "other J:\\Archive\\clients\\job-41\\report.html",
    // A SIBLING of the checkout and of its workspace, sharing their names as a prefix: must not
    // be half-matched (`<workspace>-backup\client-acme` once survived, drive gone).
    // Planted on EVERY platform, in its own separator: these used to be Windows-only while the
    // "must not survive" checks below ran everywhere, so on Linux CI they passed testing nothing
    // (2026-11-06 review).
    ...(/^[A-Za-z]:/.test(root)
      ? [
          `sibling ${root.replace(/[\\/][^\\/]+$/, "")}-backup\\client-acme\\job.html`,
          // Inside the workspace: <workspace>\…-old\… by design (like <project>\src\…), and
          // never half-matched as <project>-old.
          `sibling2 ${root}-old\\notes.txt`,
        ]
      : [
          `sibling ${root.replace(/\/[^/]+$/, "")}-backup/client-acme/job.html`,
          `sibling2 ${root}-old/notes.txt`,
        ]),
    `slugsib ~/.claude/projects/${slug}-old/x.jsonl`,
    // The same checkout as Git Bash and WSL print it, when it is on a drive letter; on a POSIX
    // checkout, a WSL view of a Windows drive (no checkout of this machine's to translate).
    ...(/^[A-Za-z]:/.test(root)
      ? [
          `bash cd /${root[0].toLowerCase()}${root.slice(2).replace(/\\/g, "/")}/tests`,
          `wsl /mnt/${root[0].toLowerCase()}${root.slice(2).replace(/\\/g, "/")}/main.ts`,
        ]
      : ["wsl /mnt/d/Work/client-acme/main.ts"]),
    "bash2 ls /j/Archive/clients/job-41",
    "spaces C:\\Program Files\\Vendor Tool\\bin\\tool.exe ran",
    "unc \\\\fileserver7\\jobs\\job-41\\report.html",
    'json "\\\\\\\\fileserver7\\\\jobs\\\\job-41"',
    `slug ~/.claude/projects/${slug}/session.jsonl and Q--Elsewhere-thing`,
    "url https://github.com/synapticforge1/S3D-ReportCompiler stays",
  ];
  writeFileSync(file, lines.join("\n"));
  const r = run([redact, file, "--user=zorblax"]);
  assert.equal(r.code, 0, r.out);
  has(
    r.out,
    /username:\s+1 occurrence\(s\) before, 0 after/,
    /paths:\s+0 path\(s\) or path tail\(s\) after/,
  );
  const text = readFileSync(file, "utf8");
  assert.ok(
    !/[A-Za-z]:[\\/]/.test(text.replace(/https?:\/\//g, "")),
    `a drive path survived:\n${text}`,
  );
  assert.ok(!text.includes(slug), `the project slug survived:\n${text}`);
  // The checkout itself, as written, on every platform (a POSIX checkout once went through).
  for (const form of [root, root.replace(/\\/g, "/")]) {
    assert.ok(!text.includes(form), `the checkout path survived:\n${text}`);
  }
  assert.ok(text.includes("https://github.com/synapticforge1/S3D-ReportCompiler stays"), text);
  // POSIX drive spellings, a folder name with spaces, network paths.
  for (const leak of [
    "/mnt/",
    "/j/Archive",
    "Vendor Tool",
    "Files\\",
    "fileserver7",
    "job-41",
    "client-acme",
    "-backup",
    "<project>-old",
    "<project-slug>-old",
  ]) {
    assert.ok(!text.includes(leak), `"${leak}" survived:\n${text}`);
  }
  assert.ok(text.includes("tool.exe ran") === false && /<path> ran/.test(text), text);

  // A username outside any path survives redaction by design -- and must fail the run.
  writeFileSync(file, "signed by zorblax\n");
  const residue = run([redact, file, "--user=zorblax"]);
  assert.equal(residue.code, 1, residue.out);
  has(residue.out, /not safe to publish/);
  assert.equal(
    run([redact, file, "--user=zorblax", "--check"]).code,
    1,
    "--check passed a residue",
  );

  // Email addresses are redacted (they used to pass as clean): plain, URL-encoded and
  // JSON-escaped; the ones that name no one stay. The address is never echoed.
  writeFileSync(
    file,
    [
      "Author: Kestrel Brumby <kestrel.brumby@brumby-mail.org>",
      "url mailto:kestrel%40brumby-mail.org",
      'json "kestrel\\u0040brumby-mail.org"',
      "Co-Authored-By: Claude <noreply@anthropic.com>",
      "remote git@github.com:synapticforge1/S3D-ReportCompiler.git",
      "test@example.invalid and a@b.example",
      "pkg @jrmarcum/s3d-reportcompiler@1.1.7 and actions/checkout@v5",
    ].join("\n"),
  );
  const mail = run([redact, file, "--user=zorblax"]);
  assert.equal(mail.code, 0, mail.out);
  has(mail.out, /emails:\s+3 redacted, 0 left/);
  assert.ok(!mail.out.includes("brumby-mail"), "the address was echoed");
  const mailed = readFileSync(file, "utf8");
  assert.ok(!mailed.includes("brumby-mail"), `an address survived:\n${mailed}`);
  for (const kept of [
    "noreply@anthropic.com",
    "git@github.com",
    "test@example.invalid",
    "a@b.example",
    "@jrmarcum/s3d-reportcompiler@1.1.7",
    "checkout@v5",
  ]) {
    assert.ok(mailed.includes(kept), `"${kept}" was redacted:\n${mailed}`);
  }

  // Any absolute POSIX path, not only home folders, and an HTML-entity "@" (group D, 2026-11-06).
  writeFileSync(
    file,
    [
      "out /srv/clients/acme-steel/job-41/report.html",
      "mac /Volumes/Work/acme-steel/report.html",
      "tmp /tmp/acme-steel-job/out.pdf",
      "entity kestrel&#64;brumby-mail.org",
      "code /^#./.test(v) and https://github.com/synapticforge1/S3D-ReportCompiler/actions stay",
    ].join("\n"),
  );
  const posix = run([redact, file, "--user=zorblax"]);
  assert.equal(posix.code, 0, posix.out);
  const posixText = readFileSync(file, "utf8");
  for (const leak of ["acme-steel", "/srv/", "/Volumes/", "/tmp/", "brumby-mail"]) {
    assert.ok(!posixText.includes(leak), `"${leak}" survived:\n${posixText}`);
  }
  assert.ok(
    posixText.includes("/^#./.test(v)"),
    `a regex literal was redacted as a path:\n${posixText}`,
  );
  assert.ok(
    posixText.includes("https://github.com/synapticforge1/S3D-ReportCompiler/actions"),
    posixText,
  );

  // A path is redacted WHOLE, not to its prefix (review 2, 2026-11-06): the home rule replaced
  // `C:\Users\<name>` and left the rest -- folder, employer, client, project names; a spaced
  // username left the surname and the whole path. Every spelling, every platform's test run.
  writeFileSync(
    file,
    [
      "a C:\\Users\\zorblax\\Documents\\client-acme\\job.html",
      "b C:\\Users\\zorblax\\OneDrive - Brumby Engineering Ltd\\Jobs\\acme\\x.html",
      "c C:\\Users\\Kestrel Brumby\\Downloads\\Zorblax-Quarry.zip",
      'd "C:\\\\Users\\\\zorblax\\\\Desktop\\\\Acme Steel\\\\job.html"',
      "e C:\\Users\\zorblax\\AppData\\Local\\Temp\\acme-steel\\x.txt",
      "f C:\\Users\\zorblax\\Downloads\\Zorblax Quarry Job.zip and prose after",
      "g //fileserver7/jobs/job-41/report.html",
      "h /srv/Client Jobs/acme-steel/j.html",
      "i /home/zorblax/Client Jobs/acme-steel/report.html",
      "j https://cdn.example.org/npm/x.js and //cdn.example.org/a/b stay",
    ].join("\n"),
  );
  const whole = run([redact, file, "--user=zorblax"]);
  assert.equal(whole.code, 0, whole.out);
  const wholeText = readFileSync(file, "utf8");
  for (const leak of [
    "Documents",
    "client-acme",
    "Brumby",
    "Engineering",
    "Jobs",
    "Zorblax",
    "Quarry",
    "Acme",
    "acme",
    "Local",
    "fileserver7",
    "job-41",
  ]) {
    assert.ok(!wholeText.includes(leak), `"${leak}" survived:\n${wholeText}`);
  }
  assert.ok(
    wholeText.includes("and prose after"),
    `prose after a path was swallowed:\n${wholeText}`,
  );
  assert.ok(wholeText.includes("https://cdn.example.org/npm/x.js and //cdn.example.org/a/b stay"));

  // ...and the residue check sees a tail left after a placeholder (one no rule could have made),
  // counting it without printing it.
  for (const tail of [
    "<home>\\Jobs\\acme\\x.html",
    "<path>/acme-steel/x",
    "<home> Brumby\\Downloads",
  ]) {
    writeFileSync(file, `left ${tail}\n`);
    const r2 = run([redact, file, "--user=zorblax"]);
    assert.equal(r2.code, 1, `a tail passed: ${tail}\n${r2.out}`);
    assert.ok(!/acme|Brumby/.test(r2.out), `the residue was echoed:\n${r2.out}`);
  }

  // The residue check looks WIDER than the redaction: a spelling no rule redacts fails the run,
  // without echoing it. (It used to re-apply the redaction's own pattern: 0 by construction.)
  writeFileSync(file, "contact kestrel (at) brumby-mail.org\n");
  const loose = run([redact, file, "--user=zorblax"]);
  assert.equal(loose.code, 1, loose.out);
  has(loose.out, /emails:\s+0 redacted, 1 left/, /not safe to publish/);
  assert.ok(!loose.out.includes("brumby-mail"), "the residue was echoed");
});

// ── MathJax limitations the bake works around ────────────────────────────────
//
// 🔁 RE-CHECK ON EVERY MATHJAX UPDATE (owner, 2026-11-05; roadmap task 8). Each assertion pins a
// MathJax behaviour the bake depends on, not the bake's own logic; a new MathJax that changes one
// fails here, by name, before a report can render differently.

test("MathJax limitations: entities, non-breaking spaces, ids", { timeout: TIMEOUT }, async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  // A report shell with the samples' own tex2jax config, so the delimiters are the real ones.
  const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
  const head = sample.match(/<head[^>]*>[\s\S]*?<\/head>/i)?.[0] ?? "";
  const bake = (body: string) => {
    const before = core.mathStats.failed;
    const out: string = core.bakeBody(`<html>${head}<body>${body}</body></html>`, "r9-");
    return { out, failed: core.mathStats.failed - before };
  };

  // 1. Named entities beyond MathJax's 406-name core table (&ge; is not in it) decode only
  //    because report_core imports `mathjax-full/js/util/entities/all.js`; MathJax otherwise
  //    loads them asynchronously, which a synchronous convert() never waits for. Case matters.
  //    Pinned as "typesets exactly like the character itself", not by output class: MathJax
  //    restyles some characters (Greek becomes maths italic, U+1D6E5), which is rendering.
  const ent = bake("[mathin]a &ge; b &times; c &Delta; &delta; 5&deg;[mathin]");
  assert.equal(ent.failed, 0, "an entity reached TeX undecoded");
  assert.equal(ent.out, bake("[mathin]a ≥ b × c Δ δ 5°[mathin]").out, "an entity decoded wrongly");
  //    An entity in no table stays as written, so TeX refuses it and the build fails loudly.
  assert.equal(bake("[mathin]a &notarealentity; b[mathin]").failed, 1, "unknown entity passed");

  // 2. MathJax keeps U+00A0 in \text{} but collapses ASCII spaces: &nbsp; must decode to U+00A0
  //    (as the DOM has it), not to a space. Same as &#160;; different from two spaces.
  const nb = bake("[mathin]\\text{A&nbsp;&nbsp;B}[mathin]").out;
  assert.equal(nb, bake("[mathin]\\text{A&#160;&#160;B}[mathin]").out, "&nbsp; is not U+00A0");
  assert.notEqual(nb, bake("[mathin]\\text{A  B}[mathin]").out, "MathJax now collapses U+00A0");

  // 3. CHTML emits no <svg> and no <style> of its own (portableSvg rewrites every <text> and
  //    hoists every SVG <style>, which is safe only while that holds).
  assert.ok(!/<svg|<style/i.test(ent.out), "MathJax's CHTML now emits SVG or a style block");

  // The bake's own side of the same expressions: prose that reads like an attribute is prose.
  const prose = bake("<p>Member id = 4, for = 2</p><g id=x></g><use href=#x />").out;
  assert.ok(prose.includes("Member id = 4, for = 2"), "prose was rewritten as an attribute");
  assert.ok(/id=r9-x\b/.test(prose) && /href=#r9-x\b/.test(prose), "the real tag was not");
  // A data-* attribute on a <style> is data: the sheet is still read, unconditionally.
  const css: string = core.bakeStyle(
    '<html><head><style data-type="theme" data-media="x">.ctl{color:red}</style></head></html>',
    ".rs9",
    "r9-",
  );
  assert.match(css, /color:\s*red/, "a data-type sheet was dropped");
  assert.doesNotMatch(css, /@media x/, "data-media became a media query");
});

test("CSS scoping, SVG sheets, attributes and entities, as a browser reads them", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  // What each selector MATCHES: the weight-only `:is(…, *)` that keep a removed root's weight
  // since review 5 are taken out here (that weight is the review-5 test's subject).
  const flat = (s: string) =>
    s
      .replace(/:is\((?:#|\.)?s3d-w, \*\)/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const scope = (css: string) => flat(core.scopeCss(css, ".rs9", "r9-"));

  // 1. The whole leading chain of html / body / :root is the wrapper. `html body p` used to
  //    become `.rs9 body p`, which nothing inside the wrapper matches.
  assert.equal(scope("html body p { color: red }"), ".rs9 p { color: red }");
  assert.equal(scope("html > body > p {x:y}"), ".rs9 > p {x:y}");
  assert.equal(scope(":root body {x:y}"), ".rs9 {x:y}");
  //    A sibling of <body> exists in no document; kept, `.rs9 + p` reached the next report.
  assert.equal(scope("body + p {x:y}"), "");
  // 2. A selector list splits at its top-level commas only (`.rs9 p:not(.a, .rs9 .b)` before).
  assert.equal(scope("p:not(.a, .b), q {x:y}"), ".rs9 p:not(.a, .b), .rs9 q {x:y}");

  // 3. A qualifier on body is settled against the source's own <body>, which the wrapper is
  //    not: `body.dark p` used to become `.rs9 .dark p`, a descendant's class.
  const qualified = flat(
    core.bakeStyle(
      '<html><head><style>body.dark p{color:red} body.light p{color:blue} body:hover{x:y} body:has(p){z:1}</style></head><body class="x dark"><p>t</p></body></html>',
      ".rs9",
      "r9-",
    ),
  );
  assert.match(qualified, /\.rs9 p \{color:red\}/, "the matching qualifier was not settled");
  assert.doesNotMatch(qualified, /light|blue/, "a rule its source never applied survived");
  //    A printed page is never hovered: `body:hover` holds for no source and is dropped (it used to
  //    stay on the wrapper). `:has()` depends on content, which the wrapper holds: it stays.
  assert.doesNotMatch(qualified, /hover|x:y/, "a state a printed page never has was kept");
  assert.match(qualified, /\.rs9:has\(p\) \{z:1\}/, ":has() did not stay on the wrapper");
  //    Attribute qualifiers are settled too, and read whole: the `~` inside `[class~=…]` is not
  //    a sibling combinator (the rule used to be dropped), and `html[lang=en]` is decided by the
  //    source's <html> (it used to land on the wrapper, which has no lang, and match nothing).
  const attrQualified = flat(
    core.bakeStyle(
      '<html lang="en-GB"><head><style>' +
        'body[class~="dark"] p{a:1} html[lang|=en] q{b:2} html[lang=fr] s{c:3} ' +
        "body[data-x] u{d:4} body.dark:not(.y) i{e:5} " +
        // As Chrome compares: lang's value is caseless, unless `s`; class's never is.
        'html[lang=EN-gb] b{f:6} html[lang="EN-GB" s] em{g:7} body[class="X DARK"] a{h:8}' +
        '</style></head><body class="x dark"><p>t</p></body></html>',
      ".rs9",
      "r9-",
    ),
  );
  assert.match(attrQualified, /\.rs9 p \{a:1\}/, "[class~=…] was not settled");
  assert.match(attrQualified, /\.rs9 q \{b:2\}/, "[lang|=en] was not settled");
  assert.doesNotMatch(attrQualified, /c:3|d:4/, "a rule its source never applied survived");
  //    `:not(.y)` is decided against the source <body> too (it has no `y`): it holds, and leaves
  //    nothing on the wrapper (it used to stay there, judged against the wrong element).
  assert.match(attrQualified, /\.rs9 i \{e:5\}/, "a pseudo-class after a class");
  assert.match(attrQualified, /\.rs9 b \{f:6\}/, "[lang=EN-gb] is caseless in HTML, as in Chrome");
  assert.doesNotMatch(attrQualified, /g:7|h:8/, "the s flag, or class, compared without case");

  // 4. The page's own <style> in the body moves to the report's scoped sheet; the diagram's
  //    stays in the diagram. Before, it stayed in the body, applying to EVERY report, with its
  //    #report selector matching nothing once the id was renamed.
  const doc =
    '<html><head></head><body><style>#report{color:blue}</style><div id="report">x</div>' +
    "<svg><style>text{fill:red}</style><text>t</text></svg></body></html>";
  const sheet = flat(core.bakeStyle(doc, ".rs9", "r9-"));
  assert.match(sheet, /\.rs9 #r9-report \{color:blue\}/, "the body sheet was not scoped");
  assert.doesNotMatch(sheet, /fill/, "the SVG's sheet leaked into the page's");
  const fragment: string = core.bakeBody(doc, "r9-");
  assert.doesNotMatch(fragment, /#report\{/, "the body sheet stayed, unscoped");
  assert.match(fragment, /<text fill="red">/, "the SVG sheet was not hoisted");

  // 5. What cannot be hoisted moves to the REPORT's scoped sheet -- in HTML an inline SVG's
  //    <style> applies to the whole page (2026-11-07; it was confined to its own <svg>, so
  //    diagram 1's rules missed diagram 2). A rule under @media is a condition (it was hoisted as
  //    though unconditional), and `font` has no presentation attribute (it became font="…",
  //    which the browser ignores, and the sheet was deleted).
  const svg = (s: string) => {
    const src = `<html><body><svg><style>${s}</style><text id="t">t</text></svg></body></html>`;
    return {
      body: flat(core.bakeBody(src, "r9-")),
      style: flat(core.bakeStyle(src, ".rs9", "r9-")),
    };
  };
  const media = svg("@media screen { text { fill: gray } }");
  assert.doesNotMatch(media.body, /fill="gray"|<style/, "a conditional rule was hoisted, or kept");
  assert.match(media.style, /@media screen \{ \.rs9 text \{ fill: gray \} \}/);
  const font = svg("text { font: 12px Arial } svg { opacity: .5 } #t { fill: red }");
  assert.doesNotMatch(
    font.body,
    /<text[^>]* font=|<style/,
    "a CSS-only property became an attribute",
  );
  assert.match(font.style, /\.rs9 text \{ font: 12px Arial \}/);
  assert.match(font.style, /\.rs9 svg \{ opacity: \.5 \}/, "a rule on `svg` itself");
  assert.match(font.style, /\.rs9 #r9-t \{ fill: red \}/, "an id not renamed");

  // 6. "id=" inside another attribute's value is that attribute's text.
  const attrs: string = core.bakeBody(
    '<html><body><img alt="Member id = 4" src="data:x"><a title=\'see id=q\' href="#4">x</a><g id=x></g></body></html>',
    "r9-",
  );
  assert.ok(attrs.includes('alt="Member id = 4"'), "alt text was rewritten as an id");
  assert.ok(attrs.includes("title='see id=q'"), "title text was rewritten as an id");
  assert.match(attrs, /<g id=r9-x>/, "the real id was not renamed");

  // 7. The verification's decoder: named symbols and hex references decode; an impossible
  //    reference is U+FFFD, as a browser reads it (it threw a RangeError); one pass only.
  assert.equal(core.decodeEntities("5&deg; &phi; &Delta; &#x3C6; &#966;"), "5° φ Δ φ φ");
  assert.equal(core.decodeEntities("&#99999999; &#0; &#xD800;"), "� � �");
  assert.equal(core.decodeEntities("&amp;#60; &notanentity;"), "&#60; &notanentity;");
});

test("a second batch starts clean, and the reference guard is the core's", async () => {
  // A FRESH process: the counters under test are module-level, and other tests here bake too.
  const probe = join(work, "state-probe.mjs");
  const coreUrl = pathToFileURL(join(ROOT, "src", "report_core.ts")).href;
  const config =
    "<script type=\"text/x-mathjax-config\">MathJax.Hub.Config({tex2jax:{inlineMath:[['[mathin]','[mathin]']],displayMath:[['[math]','[math]']]}});</script>";
  writeFileSync(
    probe,
    [
      `import * as core from ${JSON.stringify(coreUrl)};`,
      // Batch 1: a config declaring `$` (the fallback no longer does) and one bad expression.
      `core.bakeBody(${JSON.stringify(`<html><head><script type="text/x-mathjax-config">MathJax.Hub.Config({tex2jax:{inlineMath:[['$','$']]}});</script></head><body>$\\frac{1}{$</body></html>`)}, "r0-");`,
      `const before = core.mathStats.failed;`,
      `const batch2 = () => core.bakeBody(${JSON.stringify(`<html><head>${config}</head><body>Cost: $5 per bolt. [mathin]x^2[mathin]</body></html>`)}, "r0-");`,
      `const inherited = { failed: core.mathStats.failed, leftovers: core.findLeftoverMath(batch2()) };`,
      `core.resetBakeState();`,
      `const clean = { failed: core.mathStats.failed, leftovers: core.findLeftoverMath(batch2()), converted: core.mathStats.converted,`,
      `  sets: core.delimSignatures.size + core.skippedDelims.size + core.svgStyleWarnings.size, audit: Object.values(core.audit).reduce((a, b) => a + b, 0) };`,
      `console.log(JSON.stringify({ before, inherited, clean }));`,
      "",
    ].join("\n"),
  );
  const p = run([probe]);
  assert.equal(p.code, 0, p.out);
  const { before, inherited, clean } = JSON.parse(p.out.trim().split("\n").pop() ?? "{}");
  assert.equal(before, 1, "batch 1 should have one failure");
  // Without the reset, the clean batch is refused for the earlier batch's state (measured).
  assert.equal(inherited.failed, 1);
  assert.deepEqual(inherited.leftovers, ['1 x "$"']);
  // After it, the same batch is clean: no failure carried over, no "$" it never declared.
  assert.equal(clean.failed, 0);
  assert.deepEqual(clean.leftovers, []);
  assert.equal(clean.converted, 1, "the counters restart from zero");
  assert.equal(clean.audit, 0, "an audit counter survived the reset");
  assert.equal(clean.sets, 1, "only batch 2's own delimiter signature remains");

  // The reference guard, now exported. A correct bake: nothing broken.
  const core = await import(coreUrl);
  const src =
    '<html><body><svg><defs><linearGradient id="g"></linearGradient></defs>' +
    '<rect fill="url(#g)"/><use href="#gone"/></svg></body></html>';
  const ok = core.findBrokenReferences([
    {
      source: src,
      style: core.bakeStyle(src, ".rs0", "r0-"),
      body: core.bakeBody(src, "r0-"),
      prefix: "r0-",
    },
  ]);
  // #gone dangles in the source already: excused under its prefix, not counted as broken.
  assert.deepEqual(ok, { references: 2, unresolved: 1, broken: [] });
  // A bake whose sheet still names the old id: broken, named by report and target.
  const bad = core.findBrokenReferences([
    {
      source: src,
      style: ".rs0 rect { fill: url(#g) }",
      body: core.bakeBody(src, "r0-"),
      prefix: "r0-",
    },
  ]);
  assert.deepEqual(bad.broken, [{ report: 0, target: "g" }]);
  // Per report: report 0's dangling #grad does not excuse report 1's broken #grad.
  const two = core.findBrokenReferences([
    { source: '<a href="#grad"></a>', style: "", body: '<a href="#r0-grad"></a>', prefix: "r0-" },
    {
      source: '<g id="grad"></g><a href="#grad"></a>',
      style: "",
      body: '<g id="r1-grad"></g><a href="#grad"></a>',
      prefix: "r1-",
    },
  ]);
  assert.deepEqual(two.broken, [{ report: 1, target: "grad" }]);
});

test("full review, group A: no wrong content passes -- maths, body, tags, CSS, labels", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  // What selectors match, without review 5's weight-only `:is(…, *)` (the review-5 test's subject).
  const flat = (s: string) =>
    s
      .replace(/:is\((?:#|\.)?s3d-w, \*\)/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const cfg = (inline: string, display = "") =>
    `<script type="text/x-mathjax-config">MathJax.Hub.Config({tex2jax:{${inline}${display}}});</script>`;
  const page = (head: string, body: string) =>
    `<html><head>${head}</head><body>${body}</body></html>`;

  // A1. Maths can no longer pass as prose.
  //  - The config read in every JavaScript spelling: quoted keys, \u / \x escapes.
  core.resetBakeState();
  const quoted = `<script>MathJax.Hub.Config({"tex2jax":{"inlineMath":[["\\\\(","\\\\)"]]}});</script>`;
  assert.deepEqual(
    core.parseDelimiters(page(quoted, "")).map((d: { open: string }) => d.open),
    ["\\("],
  );
  assert.deepEqual(
    core
      .parseDelimiters(page(cfg("inlineMath:[['\\u0024','\\x24']]"), ""))
      .map((d: { open: string }) => d.open),
    ["$"],
  );
  //  - A config whose every pair is refused uses NO delimiters, not the fallback: prose stays prose.
  core.resetBakeState();
  const refused = cfg("inlineMath:[['\\(','\\)']],", "displayMath:[['\\[','\\]']]");
  assert.deepEqual(core.parseDelimiters(page(refused, "")), []);
  const prose = core.bakeBody(page(refused, "<p>Cost $5 per bolt, total $10 each</p>"), "r0-");
  assert.ok(prose.includes("Cost $5 per bolt, total $10 each"), "prose was typeset as maths");
  //  - The fallback has no bare $, so a report with no config keeps its costs as prose too.
  assert.ok(!core.FALLBACK_DELIMS.some((d: { open: string }) => d.open === "$"));
  //  - The guard looks for every standard delimiter, declared or not, and for failures.
  core.resetBakeState();
  const unread = core.bakeBody(page(refused, "<p>\\(a+b=12.5\\)</p>"), "r0-");
  assert.ok(
    core.findLeftoverMath(unread).some((l: string) => l.includes('"\\("')),
    "\\( passed the guard",
  );
  core.resetBakeState();
  const failed = core.bakeBody(
    page(cfg("inlineMath:[['[mathin]','[mathin]']]"), "[mathin]x^^2[mathin]"),
    "r0-",
  );
  assert.ok(
    core.findLeftoverMath(failed).some((l: string) => /failed to typeset/.test(l)),
    "a failure with no TeX command passed the guard",
  );
  //  - And the PDF check does too.
  const pdfObs = {
    text: "the result \\(a+b\\) here",
    pages: 1,
    imagePaints: 0,
    diagramTitlePages: [],
    diagramAxisPages: [],
    headingPages: [1],
    blankPages: [],
  };
  assert.ok(
    core.compareAgainstPdf({ words: new Set(), numbers: new Set(), expectedImages: 0 }, pdfObs, 1)
      .leftoverLatex.length > 0,
    "\\( in the PDF text passed",
  );

  // A3. Text after </body> (or before <body>) is the reader's: in the bake AND the verification.
  core.resetBakeState();
  const tail = "<html><head></head>Before 41.5<body><p>Kept 12.5</p></body><p>Lost 99.9</p></html>";
  const tailBody = core.bakeBody(tail, "r0-");
  assert.ok(
    tailBody.includes("99.9") && tailBody.includes("41.5"),
    "the bake dropped text outside <body>",
  );
  const tokens = core.extractSourceTokens([tail]);
  assert.ok(
    tokens.numbers.has("99.9") && tokens.numbers.has("41.5"),
    "the verification dropped it too",
  );

  // A4. Tags are read quote-aware: a ">" inside a value no longer hides what follows it.
  core.resetBakeState();
  const gt = core.bakeBody(
    page(
      "",
      '<svg><linearGradient title="ratio > 1" id="g"></linearGradient>' +
        '<rect title="a > b" onclick="void 0" fill="url(#g)"/><use title="x > y" href="#g"/>' +
        '<meta title="p > q" http-equiv="refresh"></svg>',
    ),
    "r0-",
  );
  assert.match(gt, /id="r0-g"/, "an id after a quoted > was not renamed");
  assert.match(gt, /href="#r0-g"/, "an href after a quoted > was not renamed");
  assert.doesNotMatch(gt, /onclick|<meta/, "a handler or <meta> after a quoted > survived");
  const brokenSrc =
    '<svg><linearGradient id="g"></linearGradient><use title="a > b" href="#g"/></svg>';
  const broken = core.findBrokenReferences([
    {
      source: brokenSrc,
      style: "",
      body: '<svg><linearGradient id="r0-g"></linearGradient><use title="a > b" href="#g"/></svg>',
      prefix: "r0-",
    },
  ]);
  assert.deepEqual(
    broken.broken,
    [{ report: 0, target: "g" }],
    "the guard missed a reference after a quoted >",
  );
  // An \eqref href is percent-encoded; the guard decodes it as a browser does.
  assert.deepEqual(
    core.findBrokenReferences([
      {
        source: "",
        style: "",
        body: '<mjx-x id="r0-mjx-eqn:t1"></mjx-x><a href="#r0-mjx-eqn%3At1">(1)</a>',
        prefix: "r0-",
      },
    ]).broken,
    [],
    "a correct \\eqref was called broken",
  );

  // A5. CSS keeps applying exactly where it applied.
  const scoped = (
    css: string,
    html = '<html lang="en"><head></head><body class="dark"></body></html>',
  ) => {
    core.resetBakeState();
    return flat(
      core.bakeStyle(html.replace("</head>", `<style>${css}</style></head>`), ".rs0", "r0-"),
    );
  };
  assert.match(
    scoped('rect[fill="#ffcc00"]{a:1}'),
    /\[fill="#ffcc00"\]/,
    "a hex colour was renamed as an id",
  );
  assert.match(
    scoped('[id="x"]{a:1} a[href^="#top"]{b:2}'),
    /\[id="r0-x"\].*\[href\^="#r0-top"\]/,
    "id-valued attributes not renamed",
  );
  assert.equal(scoped("html > p {a:1}"), "", "html > p reached the report's top-level elements");
  assert.equal(scoped("body:not(.dark) p {a:1}"), "", ":not was judged against the wrapper");
  assert.match(scoped("body:not(.light) p {a:1}"), /^\.rs0 p \{a:1\}$/);
  assert.equal(
    scoped("body:first-child p {a:1} body:hover p {b:2}"),
    "",
    "structural / dynamic states",
  );
  assert.match(
    scoped("html:lang(en) p {a:1} body:nth-child(2) q {b:2}"),
    /\.rs0 p \{a:1\}.*\.rs0 q \{b:2\}/,
  );
  assert.match(
    scoped("@scope (.card) { p {a:1} }"),
    /^@scope \(\.rs0 \.card\) \{ p \{a:1\} \}$/,
    "@scope was not scoped",
  );
  assert.match(scoped("@starting-style { p {a:1} }"), /^@starting-style \{ \.rs0 p \{a:1\} \}$/);
  const unknown = scoped("@document url-prefix() { p {a:1} } q {b:2}");
  assert.equal(unknown, ".rs0 q {b:2}", "an unknown at-rule passed through unscoped");
  assert.ok(
    [...core.cssWarnings].some((w: string) => w.startsWith("@document")),
    "the dropped at-rule was not named",
  );
  assert.equal(core.bakeRemovals.atRules, 1, "the dropped at-rule was not counted");

  // A6. Equation labels are per report, and reset per batch.
  core.resetBakeState();
  const label = page(
    cfg("inlineMath:[['[mathin]','[mathin]']],", "displayMath:[['[math]','[math]']]"),
    "[math]x=1 \\label{eq}\\tag{1}[math]",
  );
  core.bakeBody(label, "r0-");
  core.bakeBody(label, "r1-");
  assert.equal(core.mathStats.failed, 0, "the same \\label in two reports failed");
  core.resetBakeState();
  core.bakeBody(label, "r0-");
  assert.equal(core.mathStats.failed, 0, "a \\label failed after a reset");

  // Every removal is counted.
  core.resetBakeState();
  core.bakeBody(page("", '<meta charset="x"><p onclick="void 0">x</p><style>p{}</style>'), "r0-");
  core.bakeStyle(page("<style>@import url(x.css); p{}</style>", ""), ".rs0", "r0-");
  assert.deepEqual(
    { ...core.bakeRemovals },
    {
      activeAttributes: 1,
      metaBaseTags: 1,
      blocklessAtRules: 1,
      atRules: 0,
      bodySheetsMoved: 1,
      noscript: 0,
    },
  );
});

test(
  "full review, group A: linked and odd report entries are never dropped",
  { timeout: TIMEOUT },
  () => {
    const input = control("control-custom-delimiters", join(work, "links"));
    const elsewhere = join(work, "links-elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    // A FILE symlink needs Developer Mode or admin rights on Windows: without them it fails with
    // EPERM, a reason that has nothing to do with this test (2026-11-06, review 2). Probed once;
    // the link cases run wherever links can be made, and say so where they cannot.
    const canSymlink = (() => {
      const probe = join(elsewhere, "probe");
      writeFileSync(probe, "");
      try {
        symlinkSync(probe, `${probe}.link`, "file");
        return true;
      } catch {
        return false;
      }
    })();
    if (canSymlink) {
      // A report that is a symbolic link: compiled, not dropped (it was: 12 of 13, PASS).
      writeFileSync(join(elsewhere, "e_report.html"), readFileSync(join(input, "d_report.html")));
      symlinkSync(join(elsewhere, "e_report.html"), join(input, "e_report.html"), "file");
      const r = run([MAIN, input, join(work, "links-out", "c.pdf")]);
      assert.equal(r.code, 0, tail(r.out));
      has(r.out, /Compiling 2 report\(s\)/, /per-report: 2\/2/);
    } else {
      console.log("  (symlink cases skipped: this account cannot create file symlinks)");
    }

    // A broken link or a folder named *.html: refused, named.
    const odd = control("control-custom-delimiters", join(work, "links-odd"));
    if (canSymlink) {
      symlinkSync(join(elsewhere, "missing.html"), join(odd, "gone_report.html"), "file");
    }
    mkdirSync(join(odd, "folder_report.html"));
    const o = run([MAIN, odd, join(work, "links-odd-out", "c.pdf")]);
    assert.equal(o.code, 1, tail(o.out));
    has(o.out, /Not a readable report file/, /folder_report\.html/);
    if (canSymlink) has(o.out, /gone_report\.html/);
    hasNot(o.out, /Compiling/);

    // An output that is a HARD link to a report: refused (realpath cannot see it).
    const hl = control("control-custom-delimiters", join(work, "links-hard"));
    const outDir = join(work, "links-hard-out");
    mkdirSync(outDir, { recursive: true });
    linkSync(join(hl, "d_report.html"), join(outDir, "x.html"));
    const original = readFileSync(join(hl, "d_report.html"), "utf8");
    const h = run([MAIN, hl, join(outDir, "x.pdf")]);
    assert.equal(h.code, 1, tail(h.out));
    has(h.out, /The output would overwrite a source report/);
    assert.equal(
      readFileSync(join(hl, "d_report.html"), "utf8"),
      original,
      "the report was overwritten",
    );
  },
);

test("full review, group C: a build says what happened", { timeout: TIMEOUT }, async () => {
  const input = control("control-custom-delimiters", join(work, "c-input"));
  const out = (name: string) => join(work, name, "c.pdf");

  // A setting that is set but cannot be honoured stops the build, named, before anything runs.
  for (const [env, why] of [
    [{ CHROME_PATH: join(work, "no-such-chrome.exe") }, /CHROME_PATH names no file/],
    [{ S3D_CHROME_NO_SANDBOX: "maybe" }, /S3D_CHROME_NO_SANDBOX="maybe" is not/],
    [{ S3D_CHROME_TIMEOUT_MS: "soon" }, /S3D_CHROME_TIMEOUT_MS="soon" is not a number of milli/],
    // Past what a timer holds it fired after 1 ms and killed Chrome at once (2026-11-06 review).
    [{ S3D_CHROME_TIMEOUT_MS: "2147483648" }, /="2147483648" is not a number of milliseconds/],
  ] as const) {
    const r = run([MAIN, input, out("c-settings")], { env: { ...process.env, ...env } });
    assert.equal(r.code, 1, tail(r.out));
    has(r.out, why);
    hasNot(r.out, /Compiling/);
  }

  // A folder as the output: refused up front, not a Chrome stack trace and a stray .html. Named
  // `.pdf`, or the .pdf rule (2026-11-06, review 2) refuses it first.
  const folder = join(work, "c-folder-out.pdf");
  mkdirSync(folder, { recursive: true });
  const f = run([MAIN, input, folder]);
  assert.equal(f.code, 1, tail(f.out));
  has(f.out, /A folder is where the build must write a file/);
  assert.ok(!existsSync(folder.replace(/\.pdf$/, ".html")), "a stray .html was left beside it");

  // A failed verification: the PDF is NOT given its final name, and --no-keep-html keeps the HTML.
  const hidden = control("control-hidden-content", join(work, "c-hidden"));
  const pdf = out("c-failed");
  const v = run([MAIN, hidden, pdf, "--no-keep-html"]);
  assert.equal(v.code, 1, tail(v.out));
  has(v.out, /VERIFICATION FAILED/, /NOT given its/);
  hasNot(v.out, /^Created /m);
  assert.ok(!existsSync(pdf), "an unverified PDF sat under the final name");
  assert.ok(
    existsSync(pdf.replace(/\.pdf$/, ".unverified.pdf")),
    "the unverified PDF was not kept",
  );
  assert.ok(
    existsSync(pdf.replace(/\.pdf$/, ".html")),
    "--no-keep-html deleted the HTML of a failed build",
  );

  // A good build: the final name, and only it.
  const goodPdf = out("c-good");
  const g = run([MAIN, input, goodPdf]);
  assert.equal(g.code, 0, tail(g.out));
  assert.ok(existsSync(goodPdf) && !existsSync(goodPdf.replace(/\.pdf$/, ".unverified.pdf")));

  // The wall-clock bound kills a process that outlives it (Chrome's budget bounds only the page).
  const rt = await import(pathToFileURL(join(ROOT, "src", "report_runtime.ts")).href);
  const t0 = Date.now();
  const slow = await rt.runWithTimeout(
    process.execPath,
    ["-e", "setTimeout(() => {}, 60000)"],
    500,
  );
  assert.equal(slow.timedOut, true, "the process was not stopped");
  assert.ok(Date.now() - t0 < 20_000, `it took ${Date.now() - t0} ms to stop`);
});

test("the bake carries no event handlers or javascript: URLs", async () => {
  // A report is user-supplied HTML; the render must not execute anything from it (#55).
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const out: string = core.bakeBody(
    '<html><body><p onclick="void 0" title="onclick=text">x</p>' +
      '<a href=" javascript:void 0">y</a><a href="#ok">z</a><g id="ok"></g></body></html>',
    "r9-",
  );
  assert.doesNotMatch(out, /<p[^>]*\sonclick=/i, "an event-handler attribute survived");
  assert.ok(out.includes('title="onclick=text"'), "another attribute's text was touched");
  assert.ok(out.includes('href="#"'), "a javascript: URL survived");
  assert.ok(out.includes('href="#r9-ok"'), "an ordinary link was changed");
  // And the assembled document forbids scripting AND outside loads itself, whatever the bake might
  // miss: images and fonts from embedded data only (plus MathJax's font origin, for the browser).
  const csp =
    /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(
      core.assembleDocument([out], [""], ""),
    )?.[1] ?? "";
  for (const directive of [
    "default-src 'none'",
    "script-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "img-src data:",
    // MathJax's font folder only, not the whole jsDelivr host (group E, 2026-11-06).
    "font-src data: https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/output/chtml/fonts/woff-v2/",
    "style-src 'unsafe-inline'",
  ]) {
    assert.ok(csp.split(/;\s*/).includes(directive), `the policy lacks "${directive}": ${csp}`);
  }
  // <meta http-equiv> (a refresh navigates; no policy stops it) and <base> leave a report's body.
  const headless: string = core.bakeBody(
    '<html><body><meta http-equiv="refresh" content="0"><base href="https://example.invalid/"><p>kept</p></body></html>',
    "r9-",
  );
  assert.doesNotMatch(headless, /<meta|<base/i, "a <meta> or <base> survived in the body");
  assert.ok(headless.includes("<p>kept</p>"), "content went with it");
});

test("the render loads nothing from another host", { timeout: TIMEOUT }, async () => {
  // A report pointing at a counting server on 127.0.0.1 in six spellings. The four images the
  // BUILD fetches, once each, and embeds (owner, 2026-11-09: "a linked image must fetch the image
  // for inclusion into the pdf"); the render itself loads nothing -- the two CSS backgrounds,
  // which the document's policy blocks, are never requested, and the build counts both.
  const hits = new Map<string, number>();
  const png = Buffer.from(PNG_4X2, "base64");
  const counting: Handler = (req, res) => {
    const path = req.url ?? "";
    hits.set(path, (hits.get(path) ?? 0) + 1);
    if (/^\/[a-d]\.png$/.test(path)) {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(png);
    } else {
      res.writeHead(404);
      res.end();
    }
  };
  const r = await withFakeJsr(counting, (origin) => {
    const src = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    // alt="": a broken <img> otherwise draws Chrome's broken-image icon, which counts as an
    // image paint (blocked and 404 alike) and fails the build for a reason this test is not about.
    // Each 40 px wide: the 4 by 2 image at its own size is under 2 pt, which the check calls unseen.
    const w = `style="width:40px"`;
    const refs =
      `<img alt="" ${w} src="${origin}/a.png"><img alt="" ${w} src='${origin}/b.png'>` +
      `<img alt="" ${w} src=${origin}/c.png><img alt="" ${w} srcset="${origin}/d.png 2x">` +
      `<p style="background:url(${origin}/e.png)">ref</p>`;
    let v = src.replace(/<body([^>]*)>/i, (m) => `${m}${refs}`);
    v = v.replace("</head>", `<style>.x{background:url("${origin}/f.png")}</style></head>`);
    assert.notEqual(v, src, "could not plant the references");
    const dir = join(work, "external");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "x_report.html"), v);
    return runAsync([MAIN, dir, join(dir, "out", "c.pdf")], { env: process.env });
  });
  assert.equal(r.code, 0, r.out);
  has(
    r.out,
    /links: {4}4 linked image\(s\) embedded \(4 from the web\)/,
    /baked HTML still has 0 script\(s\) and 2 external ref\(s\)/,
    /PASS/,
  );
  assert.deepEqual(
    Object.fromEntries([...hits].sort()),
    { "/a.png": 1, "/b.png": 1, "/c.png": 1, "/d.png": 1 },
    "the build fetches each image once; the render requests nothing",
  );
});

test(
  "maths fonts: cached per MathJax version, adopted once, kept only if they are fonts",
  {
    timeout: TIMEOUT,
  },
  async () => {
    // The real fonts, wherever this checkout's cache holds them (flat before 2026-11-06, a version
    // folder after). Seeded by one sample build if the cache is empty.
    const fontsRoot = join(ROOT, ".mathjax-fonts");
    const fontFiles = () => {
      if (!existsSync(fontsRoot)) return [] as string[];
      const out: string[] = [];
      for (const e of readdirSync(fontsRoot, { withFileTypes: true })) {
        if (e.isFile() && e.name.endsWith(".woff")) out.push(join(fontsRoot, e.name));
        if (e.isDirectory()) {
          for (const f of readdirSync(join(fontsRoot, e.name))) {
            if (f.endsWith(".woff")) out.push(join(fontsRoot, e.name, f));
          }
        }
      }
      return out;
    };
    if (fontFiles().length === 0) run([MAIN, SAMPLES, join(work, "fonts-seed", "c.pdf")]);
    const real = new Map(fontFiles().map((p) => [p.replace(/^.*[\\/]/, ""), p]));
    assert.ok(real.size > 0, "no cached fonts to serve");
    const serveReal: Handler = (req, res) => {
      const p = real.get(decodeURIComponent((req.url ?? "").replace(/^.*\//, "")));
      if (!p) return json({}, 404)(req, res);
      res.writeHead(200, { "content-type": "font/woff" });
      res.end(readFileSync(p));
    };
    const input = control("control-custom-delimiters", join(work, "fonts-in"));
    const buildIn = (name: string, origin: string) => {
      const cwd = join(work, name);
      mkdirSync(cwd, { recursive: true });
      return runAsync([MAIN, input, join(cwd, "out", "c.pdf")], {
        cwd,
        env: { ...process.env, S3D_FONT_ORIGIN: origin },
      }).then((r) => ({ ...r, cwd }));
    };
    const versioned = (cwd: string) => {
      const root = join(cwd, ".mathjax-fonts");
      if (!existsSync(root)) return { dirs: [] as string[], flat: [] as string[] };
      const all = readdirSync(root, { withFileTypes: true });
      return {
        dirs: all.filter((e) => e.isDirectory()).map((e) => e.name),
        flat: all.filter((e) => e.isFile()).map((e) => e.name),
      };
    };

    // 1. A fresh folder: fetched, kept under a folder that names the MathJax version.
    const fresh = await withFakeJsr(serveReal, (o) => buildIn("fonts-fresh", o));
    assert.equal(fresh.code, 0, fresh.out);
    has(fresh.out, /PASS/);
    const v = versioned(fresh.cwd);
    assert.deepEqual(v.flat, [], "a font was cached flat, without its version");
    assert.ok(v.dirs.length === 1 && /mathjax@3\.2\.2/.test(v.dirs[0]), `cache folders: ${v.dirs}`);
    //    Bytes from the test hook are kept apart from the real cache (group C).
    assert.ok(
      v.dirs[0].startsWith("test-hook_"),
      `the hook's fonts went into the real cache: ${v.dirs}`,
    );

    // 2. A 200 that is not a font (a captive portal's page): refused, nothing cached.
    const portal: Handler = (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body>Please sign in to the network</body></html>");
    };
    const p = await withFakeJsr(portal, (o) => buildIn("fonts-portal", o));
    assert.equal(p.code, 1, p.out);
    has(p.out, /the maths fonts could not be loaded/, /did not return a font \(text\/html/);
    assert.ok(
      versioned(p.cwd).dirs.every(
        (d) => readdirSync(join(p.cwd, ".mathjax-fonts", d)).length === 0,
      ),
      "a page was cached as a font",
    );

    // 3. An earlier release's FLAT cache is adopted -- the server fails, so nothing may be fetched.
    const adoptCwd = join(work, "fonts-adopt");
    mkdirSync(join(adoptCwd, ".mathjax-fonts"), { recursive: true });
    for (const [n, path] of real)
      writeFileSync(join(adoptCwd, ".mathjax-fonts", n), readFileSync(path));
    const a = await withFakeJsr(json({}, 500), (o) => buildIn("fonts-adopt", o));
    assert.equal(a.code, 0, a.out);
    assert.deepEqual(
      versioned(adoptCwd).flat,
      [],
      "the flat files were not moved into the version folder",
    );

    // 2b. A download cut short still starts `wOFF`: refused by its header's recorded length.
    const truncated: Handler = (req, res) => {
      const p = real.get(decodeURIComponent((req.url ?? "").replace(/^.*\//, "")));
      if (!p) return json({}, 404)(req, res);
      const bytes = readFileSync(p);
      res.writeHead(200, { "content-type": "font/woff" });
      res.end(bytes.subarray(0, bytes.length >> 1));
    };
    const cut = await withFakeJsr(truncated, (o) => buildIn("fonts-cut", o));
    assert.equal(cut.code, 1, cut.out);
    has(cut.out, /did not return a font \(font\/woff, \d+ bytes\)/);

    // 4. A cached file that is not a font is fetched again, not embedded.
    const dir = join(adoptCwd, ".mathjax-fonts", versioned(adoptCwd).dirs[0]);
    const victim = readdirSync(dir)[0];
    writeFileSync(join(dir, victim), "not a font");
    const r = await withFakeJsr(serveReal, (o) => buildIn("fonts-adopt", o));
    assert.equal(r.code, 0, r.out);
    assert.equal(
      readFileSync(join(dir, victim)).subarray(0, 4).toString(),
      "wOFF",
      "not re-fetched",
    );
  },
);

test("the verification does not expect TeX settings in the PDF, only what prints", async () => {
  // Found by the first real SkyCiv zip (2026-11-06): `\color{blue}{\text{ NONCOMPACT}}` made
  // "blue" missing from a correct PDF. Each member of the class, and each printed argument kept.
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const tex = [
    String.raw`\rightarrow\color{blue}{\text{ NONCOMPACT}}`,
    String.raw`\color[rgb]{0.25,0.75,1}{\text{shaded}}`,
    String.raw`\textcolor{crimson}{\text{flagged}}`,
    String.raw`\colorbox{yellow}{\text{boxed}}`,
    String.raw`\fcolorbox{magenta}{orange}{\text{framed}}`,
    String.raw`\hspace{17em} \hspace*{19pt} \mspace{23mu} \kern29pt \mkern 31mu \raise 37pt\hbox{lifted}`,
    String.raw`\rule[41pt]{43pt}{47pt} \raisebox{53pt}{\text{raised}}`,
    String.raw`a \\[59pt] b \\ [kept]`,
    String.raw`\phantom{invisible} \hphantom{6100} \vphantom{ghost}`,
    String.raw`\label{eqlabel} \require{cancel} \style{font-weight:bold}{\text{styled}}`,
    String.raw`\class{marker}{\text{classed}} \cssId{anchor}{\text{identified}}`,
    String.raw`\unicode[Arial]{8710} \enclose{circle}[mathcolor="teal"]{\text{circled}}`,
    String.raw`\bbox[violet,5px]{\text{bboxed}} \href{https://example.org/xyz}{\text{linked}}`,
    String.raw`\begin{array}{clr} 67 \end{array} \begin{aligned} 71 \end{aligned}`,
  ].join(" ");
  const tokens = core.extractSourceTokens([`<body>[math]${tex}[math] 2.5</body>`]);
  for (const gone of [
    "blue",
    "rgb",
    "crimson",
    "yellow",
    "magenta",
    "orange",
    "invisible",
    "ghost",
    "eqlabel",
    "cancel",
    "font",
    "weight",
    "bold",
    "marker",
    "anchor",
    "arial",
    "circle",
    "mathcolor",
    "teal",
    "violet",
    "https",
    "example",
    "xyz",
    "array",
    "clr",
    "aligned",
  ]) {
    assert.ok(!tokens.words.has(gone), `"${gone}" is a setting, but is expected in the PDF`);
  }
  for (const gone of [
    "0.25",
    "0.75",
    "17",
    "19",
    "23",
    "29",
    "31",
    "37",
    "41",
    "43",
    "47",
    "53",
    "59",
    "6100",
    "8710",
  ]) {
    assert.ok(!tokens.numbers.has(gone), `${gone} is a setting, but is expected in the PDF`);
  }
  for (const kept of [
    "noncompact",
    "shaded",
    "flagged",
    "boxed",
    "framed",
    "lifted",
    "raised",
    "kept",
    "styled",
    "classed",
    "identified",
    "circled",
    "bboxed",
    "linked",
  ]) {
    assert.ok(tokens.words.has(kept), `"${kept}" prints, but is no longer checked`);
  }
  for (const kept of ["67", "71", "2.5"]) assert.ok(tokens.numbers.has(kept), `${kept} prints`);
});

test("review 2, group A: the bake and the verification read markup as a browser does", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const cfg = `<script>MathJax={tex2jax:{inlineMath:[['[mathin]','[mathin]']]}}</script>`;
  const doc = (body: string, head = "") =>
    `<html><head>${cfg}${head}</head><body>${body}</body></html>`;
  const bake = (src: string) => {
    core.resetBakeState();
    const body: string = core.bakeBody(src, "r0-");
    const style: string = core.bakeStyle(src, ".rs0", "r0-");
    return { body, style, guard: core.findLeftoverMath(body) as string[] };
  };
  const expects = (src: string) => core.extractSourceTokens([src]);

  // Maths pairs within one text run, as MathJax does: two strays across cells are NOT one
  // expression (it typeset the cells between, tags and values), and the guard refuses them.
  const cells = bake(
    doc("<table><tr><td>a [mathin] b</td><td>Pn = 1234.5</td><td>[mathin] c</td></tr></table>"),
  );
  assert.ok(cells.body.includes("<td>Pn = 1234.5</td>"), "cells typeset as one expression");
  assert.ok(cells.guard.length > 0, "stray delimiters passed the guard");
  // ...never inside an attribute (it broke the tag open into the page)...
  const attr = bake(doc(`<span title="[mathin]x[mathin]">t</span>`));
  assert.ok(attr.body.includes(`title="[mathin]x[mathin]"`), "maths typeset inside an attribute");
  // ...nor in pre / code; but across a <br>, which MathJax reads as a newline, not as "<br>".
  assert.ok(!bake(doc("<pre>[mathin]x[mathin]</pre>")).body.includes("mjx-container"));
  const br = bake(doc("<p>[mathin]a<br>b[mathin]</p>"));
  assert.equal(br.guard.length, 0, br.guard.join("; "));
  assert.ok(!/mjx-c3C/.test(br.body), `"<br>" was typeset as a "<" relation`);
  // `<L_p` in maths reads as a tag to a browser and to the verifier: the bake must not typeset
  // across it either, or the verifier skips what it covers. Refused, loudly.
  assert.ok(bake(doc("<p>[mathin]L_b<L_p[mathin] so 55.5 and <b>66.6</b></p>")).guard.length > 0);

  // Comments and scripts end where the HTML parser ends them, in the bake AND the verification.
  for (const [what, src, kept] of [
    ["<!-->", doc("<!--><p>Moment 321.5</p><!-- x -->"), "321.5"],
    ["<!--->", doc("<!---><p>Moment 321.6</p><!-- x -->"), "321.6"],
    ["</script >", doc("<script>x</script ><p>Shear 77.7</p><script>y</script>"), "77.7"],
  ] as const) {
    assert.ok(bake(src).body.includes(kept), `${what}: the bake dropped the text after it`);
    assert.ok(expects(src).numbers.has(kept), `${what}: the verification does not expect it`);
  }
  // <noscript> is not drawn (scripting is on; the policy only blocks scripts): neither printed
  // nor expected.
  const ns = doc("<noscript>Enable JavaScript 999.1</noscript><p>x</p>");
  assert.ok(!bake(ns).body.includes("999.1"), "<noscript> left in the bake");
  assert.equal(core.bakeRemovals.noscript, 1);
  assert.ok(!expects(ns).numbers.has("999.1"), "<noscript> text expected in the PDF");

  // The spinner goes only while it holds no text; an element sharing its id is content.
  const spinner = doc(`<div id="loading"><img src="x.gif" alt="Loading"></div><p>r</p>`);
  assert.ok(!bake(spinner).body.includes("x.gif"));
  assert.equal(core.audit.loadersRemoved, 1);
  const section = doc(`<div id="loading"><h2>Loading</h2><p>Dead load 12.5</p></div>`);
  assert.ok(bake(section).body.includes("12.5"), "a section with the spinner's id was removed");
  assert.equal(core.audit.loadersRemoved, 0);
  assert.ok([...core.bakeWarnings].some((w: string) => w.includes(`id="loading"`)));
  assert.ok(expects(section).numbers.has("12.5"), "its values are not expected");

  // Only the gate the report's script opens is made visible; other hidden rules stay hidden.
  const reveal = `<script>jQuery('#report').css('visibility', 'visible');</script>`;
  const gated = bake(
    doc(
      `<div id="report">r</div>${reveal}`,
      "<style>#report{visibility:hidden} .old{visibility:hidden} td{line-height:100%} img{max-height:100%} #report{height:100%}</style>",
    ),
  );
  assert.match(gated.style, /#r0-report\s*\{\s*visibility: visible/);
  assert.match(gated.style, /\.old\s*\{\s*visibility:\s*hidden/, "a hidden rule was made visible");
  assert.match(gated.style, /line-height:\s*100%/, "line-height rewritten");
  assert.match(gated.style, /max-height:\s*100%/, "max-height rewritten");
  assert.match(gated.style, /height: auto/);
  assert.ok([...core.bakeWarnings].some((w: string) => w.includes(".old")));
  // A sheet wrapped in <!-- --> (CSS ignores them) keeps its rules.
  assert.match(
    bake(doc("<p class='a'>x</p>", "<style><!-- .a{color:red} --></style>")).style,
    /\.rs0 \.a/,
  );

  // The verification: an escaped \\ is a line break, not \color; an unclosed group drops nothing.
  assert.ok(expects(doc(String.raw`<p>\\color{red} 12.5</p>`)).words.has("color"));
  assert.ok(expects(doc(String.raw`<p>\color{red x 4567.8</p>`)).numbers.has("4567.8"));

  // A TeX error says what it was, not "[object Object]".
  bake(doc(String.raw`<p>[mathin]\frac{1}[mathin]</p>`));
  assert.ok(core.mathStats.failed > 0);
  assert.doesNotMatch(core.mathStats.firstFailure, /object Object/);

  // A zip entry with a second name (Info-ZIP Unicode Path, 0x7075) is refused: readers differ.
  const unicodePath = new Uint8Array([0x75, 0x70, 5, 0, 1, 0, 0, 0, 0x41]);
  await assert.rejects(
    core.readZipReports(
      testZip([{ name: "member_1_report.html", data: new Uint8Array([60]), extra: unicodePath }]),
      "p.pdf",
    ),
    /second, different name/,
  );
});

// ── SkyCiv's zip (roadmap task 16) ───────────────────────────────────────────
//
// The test zips come from the writer below, NOT from the tool's own: a reader checked only against
// its own writer shares its blind spots. It writes what the real export is (deflate, flags 2,
// made-by Unix, no extras; measured 2026-11-06 on a 75-report export) and the other legal shapes a
// zip tool produces (stored entries, data descriptors, a comment), plus each shape to be refused.

const TEST_CRC = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t.push(c >>> 0);
  }
  return (b: Uint8Array) => {
    let c = ~0;
    for (const x of b) c = t[(c ^ x) & 255] ^ (c >>> 8);
    return ~c >>> 0;
  };
})();

type TestEntry = {
  name: string | Uint8Array;
  data: Uint8Array;
  method?: number;
  flags?: number;
  /** sizes and CRC after the data (bit 3), zero in the local header */
  descriptor?: boolean;
  crc?: number;
  /** an extra field, written into both headers */
  extra?: Uint8Array;
  /** the entry comment (central directory) */
  comment?: string;
};

function testZip(
  entries: TestEntry[],
  opts: { comment?: string; gap?: boolean; zip64?: boolean } = {},
): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  for (const e of entries) {
    const name = typeof e.name === "string" ? Buffer.from(e.name, "utf8") : Buffer.from(e.name);
    const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(e.data) : Buffer.from(e.data);
    const crc = e.crc ?? TEST_CRC(e.data);
    const flags = (e.flags ?? 2) | (e.descriptor ? 8 : 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(e.descriptor ? 0 : crc, 14);
    local.writeUInt32LE(e.descriptor ? 0 : body.length, 18);
    local.writeUInt32LE(e.descriptor ? 0 : e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const extra = Buffer.from(e.extra ?? new Uint8Array(0));
    local.writeUInt16LE(extra.length, 28);
    const descriptor = Buffer.alloc(e.descriptor ? 16 : 0);
    if (e.descriptor) {
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(crc, 4);
      descriptor.writeUInt32LE(body.length, 8);
      descriptor.writeUInt32LE(e.data.length, 12);
    }
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(0x033f, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(flags, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(e.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt16LE(extra.length, 30);
    const entryComment = Buffer.from(e.comment ?? "", "utf8");
    c.writeUInt16LE(entryComment.length, 32);
    c.writeUInt32LE(0x81a40000, 38);
    c.writeUInt32LE(at, 42);
    central.push(c, name, extra, entryComment);
    parts.push(local, name, extra, body, descriptor);
    at += 30 + name.length + extra.length + body.length + descriptor.length;
  }
  if (opts.gap) {
    parts.push(Buffer.from("stray bytes"));
    at += 11;
  }
  const cd = Buffer.concat(central);
  const comment = Buffer.from(opts.comment ?? "", "utf8");
  const locator = Buffer.alloc(opts.zip64 ? 20 : 0);
  if (opts.zip64) locator.writeUInt32LE(0x07064b50, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(at, 16);
  end.writeUInt16LE(comment.length, 20);
  return new Uint8Array(Buffer.concat([...parts, cd, locator, end, comment]));
}

/** An independent read of a zip's entries: name -> unpacked bytes (zlib, not the tool's reader). */
function testUnzip(zip: Uint8Array): Map<string, Uint8Array> {
  const b = Buffer.from(zip);
  let end = b.length - 22;
  while (b.readUInt32LE(end) !== 0x06054b50) end--;
  const out = new Map<string, Uint8Array>();
  let p = b.readUInt32LE(end + 16);
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    const [n, e, c] = [b.readUInt16LE(p + 28), b.readUInt16LE(p + 30), b.readUInt16LE(p + 32)];
    const name = b.toString("utf8", p + 46, p + 46 + n);
    // A Map keeps the LAST of two equal names: a PDF added twice read as one, and "the PDF was
    // added twice" could not fail (2026-11-06, review 2). Duplicates fail here instead.
    assert.ok(!out.has(name), `"${name}" appears twice in the zip`);
    const local = b.readUInt32LE(p + 42);
    // The local header is what a streaming reader sees (and what zipWithFile rewrites): its name,
    // method and -- without a data descriptor -- CRC and sizes must be the central directory's.
    assert.equal(b.readUInt32LE(local), 0x04034b50, `${name}: no local header`);
    assert.equal(
      b.toString("utf8", local + 30, local + 30 + b.readUInt16LE(local + 26)),
      name,
      `${name}: local name`,
    );
    assert.equal(b.readUInt16LE(local + 8), b.readUInt16LE(p + 10), `${name}: local method`);
    if (!(b.readUInt16LE(local + 6) & 8)) {
      for (const [l, cd] of [
        [14, 16],
        [18, 20],
        [22, 24],
      ]) {
        assert.equal(
          b.readUInt32LE(local + l),
          b.readUInt32LE(p + cd),
          `${name}: local header field ${l}`,
        );
      }
    }
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const body = b.subarray(start, start + b.readUInt32LE(p + 20));
    const data = b.readUInt16LE(p + 10) === 8 ? inflateRawSync(body) : body;
    assert.equal(TEST_CRC(data), b.readUInt32LE(p + 16), "CRC");
    out.set(name, new Uint8Array(data));
    p += 46 + n + e + c;
  }
  return out;
}

const filesOf = (dir: string) =>
  readdirSync(dir)
    .filter((n) => n.endsWith(".html"))
    .map((n) => ({ name: n, data: new Uint8Array(readFileSync(join(dir, n))) }));

test(
  "review 3, group E: the README's first run -- no paths, the default layout",
  { timeout: TIMEOUT },
  () => {
    // Every test passed explicit paths, so the layout the README's "First run" describes was never
    // run: the #22 / #24 shape, the documented default being the untested one (2026-11-07 review).
    const two = filesOf(SAMPLES).slice(0, 2);
    // The font cache lives in the working directory: seeded from this checkout's, so these runs
    // need no network when the rest of the suite needs none.
    const fonts = join(ROOT, ".mathjax-fonts");
    // Run alone (`-t`), nothing has filled the checkout's cache yet: one build here fills it, as
    // the fonts test does, so the runs below do not each download them (review 4: order-dependent).
    if (!existsSync(fonts)) {
      const s = build(control("control-custom-delimiters", join(work, "default-seed")));
      assert.equal(s.code, 0, tail(s.out));
    }
    const seed = (dir: string) => cpSync(fonts, join(dir, ".mathjax-fonts"), { recursive: true });
    // 1. Run from a folder holding HTMLFilesToBeCompiled/: the reports there, the PDF in CompiledPDF/.
    const nested = join(work, "default-nested");
    mkdirSync(join(nested, "HTMLFilesToBeCompiled"), { recursive: true });
    seed(nested);
    for (const f of two) writeFileSync(join(nested, "HTMLFilesToBeCompiled", f.name), f.data);
    const a = run([MAIN], { cwd: nested });
    assert.equal(a.code, 0, tail(a.out));
    has(a.out, /Compiling 2 report\(s\)/, /PASS/);
    assert.ok(
      existsSync(join(nested, "CompiledPDF", "combined_report.pdf")),
      "no CompiledPDF/combined_report.pdf",
    );
    // 2. Run from the reports' own folder: the reports are the working directory's.
    const flat = join(work, "default-flat");
    mkdirSync(flat, { recursive: true });
    seed(flat);
    for (const f of two) writeFileSync(join(flat, f.name), f.data);
    const b = run([MAIN], { cwd: flat });
    assert.equal(b.code, 0, tail(b.out));
    has(b.out, /Compiling 2 report\(s\)/, /PASS/);
    assert.ok(
      existsSync(join(flat, "CompiledPDF", "combined_report.pdf")),
      "no PDF from the flat layout",
    );
    // 3. --version prints the version the package declares.
    const v = run([MAIN, "--version"]);
    assert.equal(v.code, 0, v.out);
    const version = JSON.parse(readFileSync(join(ROOT, "jsr.json"), "utf8")).version;
    assert.match(v.out, new RegExp(version.replace(/\./g, "\\.")));
  },
);

test(
  "member reports first, any other report after them (owner, 2026-11-10)",
  { timeout: TIMEOUT },
  async () => {
    // "the 'member_x_report' files are the primary target": a report of its own in the set (a
    // SkyCiv zip held '36ftGatePostCheckCaseA SkyCiv Report.html') is merged after them, however
    // its name sorts -- by a leading digit it came first.
    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    assert.deepEqual(
      core.sortReportNames([
        "36ft Gate Check.html",
        "member_10_report.html",
        "Zeta check.html",
        "member_2_report.html",
        "dir/member_1_report.html",
      ]),
      [
        "dir/member_1_report.html",
        "member_2_report.html",
        "member_10_report.html",
        "36ft Gate Check.html",
        "Zeta check.html",
      ],
    );
    // Built: the verifier's own reading order agrees (it fails a package out of order), and the
    // check of its own report is last.
    const dir = join(work, "order-members-first");
    mkdirSync(dir, { recursive: true });
    const copy = (from: string, to: string) =>
      writeFileSync(join(dir, to), readFileSync(join(SAMPLES, from)));
    copy("member_0_report.html", "member_0_report.html");
    copy("member_1_report.html", "36ft Gate Check.html");
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    hasNot(r.out, /out of reading order/);
    const html = readFileSync(join(dir, "out", "c.html"), "utf8");
    assert.ok(
      html.indexOf("MEMBER #1 DESIGN REPORT") < html.indexOf("MEMBER #2 DESIGN REPORT"),
      "the member report is not first",
    );
    // The stored PDF has no structure tree (owner, 2026-11-10: "Drop it" -- two thirds of a
    // table-heavy PDF), and the verification above read that very file and passed.
    has(r.out, /untagged: \d+ structure-tree object\(s\) dropped/);
    const { PDFDocument, PDFName } = await import("pdf-lib");
    const stored = await PDFDocument.load(readFileSync(join(dir, "out", "c.pdf")));
    assert.equal(stored.catalog.get(PDFName.of("StructTreeRoot")), undefined, "a structure tree");
    assert.equal(stored.getPages()[0].node.get(PDFName.of("StructParents")), undefined);
  },
);

test("class B re-check 3, group A: maths' single letters and operators are counted", async () => {
  // The fresh re-check (2026-11-10) found `F_y` → `F_u`, `P` → `M`, `/` → `*` and a dropped
  // parenthesis all passed: single letters and those operators were no tokens. The page texts below
  // are as the reader gives MathJax's output (a script apart from its base; at TeX's floor size,
  // joined to it -- measured; a tall parenthesis in pieces -- measured on a real zip report).
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const source =
    "<html><head><script>MathJax.Hub.Config({tex2jax:{inlineMath:[['[mathin]','[mathin]']],displayMath:[['[math]','[math]']]}});</script></head><body>" +
    "<h2>MEMBER #1 DESIGN REPORT</h2><p>Yield [mathin]F_{y}=50[mathin] ratio [mathin]P_{r}/P_{c}=0.5[mathin]</p>" +
    "<p>stress [math]F_{cr}=0.658^{\\frac{F_{y}}{F_{e}}}[math] term [math]\\left(\\frac{a}{b}\\right)^{2}[math]</p>" +
    // a script in a script, in line (h at script size, k at scriptscript: apart) and in a display
    // fraction (its terms at text size: n at script, q at scriptscript: apart)
    "<p>nested [mathin]g^{h_{k}}[mathin] shown [math]\\frac{m^{n_{q}}}{2}[math]</p></body></html>";
  const expected = core.extractSourceTokens([source]);
  const page = (text: string) => ({
    text,
    pages: 1,
    imagePaints: 0,
    diagramTitlePages: [],
    diagramAxisPages: [],
    headingPages: [1],
    blankPages: [],
  });
  const good =
    "MEMBER #1 DESIGN REPORT Yield F y = 50 ratio P r / P c = 0.5 stress F cr = 0.658 Fy Fe term ⎛ a b ⎝ ⎞ ⎠ 2 nested g h k shown m n q 2";
  assert.deepEqual(core.compareAgainstPdf(expected, page(good), 1).failures, [], "the clean page");
  const clean = core.compareEachReport([source], [good]);
  assert.ok(clean.checked, clean.reason);
  assert.deepEqual(clean.reports[0].missingWords, [], "the clean page, counted");
  for (const [what, edit, token] of [
    ["F_y printed F_u", good.replace("F y = 50", "F u = 50"), "y"],
    ["P printed M", good.replace("P r /", "M r /"), "P"],
    ["/ printed *", good.replace("P r / P c", "P r * P c"), "/"],
    ["a parenthesis dropped", good.replace("⎛ a b ⎝ ⎞ ⎠", "a b ⎞ ⎠"), "("],
    ["a fraction's letter changed", good.replace("⎛ a b", "⎛ a c"), "b"],
    // a lost letter that a printed WORD still holds: a letter is counted standing alone
    ["y lost, a word holds one", good.replace("F y = 50", "F = 50 mystery"), "y"],
    // a script printed at its base's size where TeX sets it smaller
    ["an in-line script set at its base's size", good.replace("g h k", "g hk"), "h"],
    ["a display fraction's script set at its base's size", good.replace("m n q", "m nq"), "n"],
  ] as const) {
    // Counted per report (the document's own check asks presence; a count is the report's).
    const r = core.compareEachReport([source], [edit]);
    assert.ok(r.checked, r.reason);
    const missing: string[] = r.reports[0].missingWords;
    assert.ok(
      missing.some((w: string) => w === token || w.startsWith(`${token} `)),
      `${what}: "${token}" not named (${missing.join(", ") || "nothing missing"})`,
    );
  }
});

test(
  "JPEGs re-coded losslessly: the reference's entropy data, the same pixels (2026-11-11)",
  { timeout: TIMEOUT },
  async () => {
    // Owner, 2026-11-11: the PDF "minimized"; the JPEG re-optimisation agreed after measuring
    // (21.4 % of the 36ft report's screenshots). tests/jpeg/README.md says what each fixture is.
    const { optimizeJpeg } = await import(pathToFileURL(join(ROOT, "src", "report_jpeg.ts")).href);
    const dir = join(ROOT, "tests", "jpeg");
    const { PDFDocument } = await import("pdf-lib");
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    /** A JPEG's pixels as pdf.js decodes it in a PDF -- the verifier's own path. */
    const pixels = async (jpeg: Uint8Array) => {
      const doc = await PDFDocument.create();
      const image = await doc.embedJpg(jpeg);
      doc
        .addPage([image.width, image.height])
        .drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
      const read = await pdfjs.getDocument({ data: await doc.save(), verbosity: 0 }).promise;
      const page = await read.getPage(1);
      const ops = await page.getOperatorList();
      const name = ops.argsArray[ops.fnArray.indexOf(pdfjs.OPS.paintImageXObject)][0] as string;
      return await new Promise<{ width: number; height: number; data: Uint8Array }>((r) =>
        page.objs.get(name, r as (v: unknown) => void),
      );
    };
    /** Each scan's entropy-coded data, in order. */
    const scans = (b: Uint8Array): Buffer[] => {
      const out: Buffer[] = [];
      for (let i = 2; i < b.length - 1;) {
        const m = b[i + 1];
        if (m === 0xd9) break;
        const len = (b[i + 2] << 8) | b[i + 3];
        if (m !== 0xda) {
          i += 2 + len;
          continue;
        }
        let e = i + 2 + len;
        while (
          e < b.length - 1 &&
          !(b[e] === 0xff && b[e + 1] !== 0 && !(b[e + 1] >= 0xd0 && b[e + 1] <= 0xd7))
        )
          e++;
        out.push(Buffer.from(b.subarray(i + 2 + len, e)));
        i = e;
      }
      return out;
    };
    const recoded = [
      "ycc420",
      "ycc422",
      "ycc444",
      "gray",
      "restart-rows",
      "restart-3mcu",
      "three-scans",
      "three-scans-restart",
      "already-optimal",
    ];
    for (const name of recoded) {
      const orig = new Uint8Array(readFileSync(join(dir, `${name}.jpg`)));
      const ref = new Uint8Array(readFileSync(join(dir, "jpegtran", `${name}.jpg`)));
      const ours: Uint8Array | null = optimizeJpeg(orig);
      assert.ok(ours, `${name}: not re-coded`);
      assert.ok(ours.length < orig.length, `${name}: ${ours.length} not under ${orig.length}`);
      const a = scans(ours);
      const b = scans(ref);
      assert.equal(a.length, b.length, `${name}: scan count`);
      for (const [k, s] of a.entries()) {
        assert.ok(s.equals(b[k]), `${name}: scan ${k + 1} is not jpegtran's`);
      }
      const p = await pixels(orig);
      const q = await pixels(ours);
      assert.equal(`${q.width}x${q.height}`, `${p.width}x${p.height}`, `${name}: size`);
      assert.ok(Buffer.from(q.data).equals(Buffer.from(p.data)), `${name}: pixels differ`);
    }
    // Shapes it does not read are left exactly as they are.
    for (const name of ["progressive", "arithmetic"]) {
      assert.equal(
        optimizeJpeg(new Uint8Array(readFileSync(join(dir, `${name}.jpg`)))),
        null,
        name,
      );
    }
    // Damaged input never throws, and is never "re-coded" into something else: cut short, a byte
    // of the coded data changed, a stray marker, not a JPEG at all.
    const base = new Uint8Array(readFileSync(join(dir, "ycc420.jpg")));
    const sos = base.findIndex((v, i) => v === 0xff && base[i + 1] === 0xda);
    const flipped = base.slice();
    flipped[sos + 200] ^= 0x5a;
    const marker = base.slice();
    marker[sos + 300] = 0xff;
    marker[sos + 301] = 0xd5;
    for (const [what, bytes] of [
      ["cut short", base.subarray(0, sos + 400)],
      ["a stray marker", marker],
      ["not a JPEG", new TextEncoder().encode("<svg/>")],
      ["empty", new Uint8Array(0)],
    ] as const) {
      assert.equal(optimizeJpeg(bytes), null, what);
    }
    // A changed byte still decodes (to other symbols): if it is re-coded, the pixels are the
    // damaged file's own, as pdf.js reads it.
    const r = optimizeJpeg(flipped);
    if (r) {
      const p = await pixels(flipped);
      const q = await pixels(r);
      assert.ok(
        Buffer.from(q.data).equals(Buffer.from(p.data)),
        "a damaged file re-coded differently",
      );
    }

    // Built: a sample with a JPEG in it -- re-coded in the packing, and the verifier's image check
    // (pixel for pixel against the source) passes on the stored PDF.
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    const jpeg = readFileSync(join(dir, "ycc420.jpg")).toString("base64");
    const out = join(work, "jpeg-recoded");
    mkdirSync(out, { recursive: true });
    writeFileSync(
      join(out, "member_0_report.html"),
      sample.replace(/<\/body>/i, `<p><img src="data:image/jpeg;base64,${jpeg}"></p></body>`),
    );
    const built = run([MAIN, out, join(out, "out", "c.pdf")]);
    assert.equal(built.code, 0, tail(built.out));
    has(
      built.out,
      /jpeg:\s+1 image\(s\) re-coded losslessly, 4 → 3 kB/,
      /images:\s+2 of 2 identical to their sources/,
      /PASS/,
    );
  },
);

test(
  "a report closes only what it opened: a stray </div>, a table left open (2026-11-11)",
  { timeout: TIMEOUT },
  async () => {
    // The 36ft model report has a stray </div> near its end: standing alone it closes nothing; in
    // the combined document it closed the report's styled wrapper, and 637 words printed black at
    // 16 px. Found by the style check on the report's first complete build.
    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    core.resetBakeState();
    const baked = core.bakeBody(
      "<html><body><div>a</div></div><p>b</p><table><tr><td><div>c</td></tr></table><table><tr><td>d",
      "r0-",
    );
    assert.equal(core.bakeContainment.strayDivEnds, 1, baked);
    assert.match(baked, /<div>a<\/div><p>b<\/p>/, "the stray </div> was not dropped");
    // a cell's own div is closed by its cell; the table left open is closed at the report's end
    assert.match(baked, /<td>d<\/td><\/table>\s*$/, "what the report left open was not closed");

    // Built through Chrome: the text after a stray </div> keeps its report's styles, and a report
    // after one that left a table open is not drawn inside it.
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    const dir = join(work, "contain-report");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(
        /<\/body>/i,
        `</div><p style="color:#8a1c1c;font-weight:bold">Strayend lastword</p></body>`,
      ),
    );
    writeFileSync(
      join(dir, "member_1_report.html"),
      readFileSync(join(SAMPLES, "member_1_report.html"), "utf8").replace(
        /<\/body>/i,
        "<table><tr><td>Unclosed cellword</body>",
      ),
    );
    writeFileSync(
      join(dir, "member_2_report.html"),
      readFileSync(join(SAMPLES, "member_2_report.html")),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    has(
      r.out,
      /removed:.*1 stray <\/div>\(s\) that would have closed a report's wrapper/,
      /element\(s\) a report left open, closed at its end/,
      /per-report: 3\/3/,
      /PASS/,
    );
  },
);

test(
  "an image whose src is not quoted is counted and compared (2026-11-11)",
  { timeout: TIMEOUT },
  async () => {
    // The 36ft model report writes `<img class=… src=data:image/jpeg;base64,…>`: the verifier read
    // quoted values only, so its screenshots were neither counted nor compared, and Chrome's right
    // output failed as "an image was split across a page break".
    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    const uri = "data:image/png;base64,iVBORw0KGgo=";
    for (const q of ['"', "'", ""]) {
      const doc = `<html><body><img alt=x src=${q}${uri}${q}></body></html>`;
      assert.deepEqual(core.drawnImages(doc), [uri], `src quoted with [${q}]`);
      assert.equal(core.extractSourceTokens([doc]).expectedImages, 1, `src quoted with [${q}]`);
    }
    // Built: a sample's image unquoted, counted, and compared pixel for pixel.
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    const unquoted = sample.replace(/(<img\b[^>]*?\ssrc=)"(data:[^"]*)"/i, "$1$2");
    assert.notEqual(unquoted, sample, "the sample has no quoted data image to unquote");
    const dir = join(work, "unquoted-src");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "member_0_report.html"), unquoted);
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    has(r.out, /images:\s+1 of 1 identical to their sources/, /PASS/);
  },
);

/**
 * A report in the shape of SkyCiv's model template (the 36ft report's: tables with collapsed
 * borders, zebra rows and min/max cells running over pages, a table wider than the page, a
 * bordered screenshot whose src is not quoted, an inline-block subheading, links, superscripts, a
 * stray `</div>`), made here -- no client data -- for the native renderer (roadmap task 19).
 */
function modelReport(rows: number): string {
  const jpeg = readFileSync(join(ROOT, "tests", "jpeg", "ycc420.jpg")).toString("base64");
  const css = `body { font-family: Lato, 'Helvetica Neue', Arial, sans-serif; font-size: 13px;
  line-height: 1.4285em; color: #1c2533; -webkit-print-color-adjust: exact; }
.page-break-before { page-break-before: always; }
.rep-page-header { color: #103E50; margin-bottom: 0px; }
hr { border-top: 2px solid #103E50; margin-top: 5px; }
.toc-row { display: block; margin: 4px 0px; } .toc-row a { font-weight: bold; color: black; }
.lc-subheading { font-weight: bold; font-size: 22px; display: inline-block; color: #103E50;
  border: 1px solid #103E50; padding: 8px 10px; line-height: 1.1; }
.shot { max-width: 100%; border: 1px solid; }
.job-result-table { border-collapse: collapse; margin-top: 8px; margin-bottom: 10px; }
.job-result-table .row-divider { border-top: 2px solid #666; }
.job-result-table th { background: #b9bfc1 !important; font-weight: bold; border-style: solid;
  border-color: #ddd; border-width: 0px 1px; }
.job-result-table td, .job-result-table th { text-align: right; font-size: 12px; padding: 1px 4px 1px 10px; }
.job-result-table td { font-family: "Courier New", Courier, monospace; border: 1px solid #ddd; }
.job-result-table tr:nth-child(even) { background: rgba(212, 212, 212, 0.59); }
.job-result-table td.max { background-color: #ff5d5d; } .job-result-table td.min { background-color: #9ad873; }
table, td, tr, th { page-break-inside: avoid !important; }
.job-result-container { page-break-inside: avoid; }
.subheading { font-weight: bold; font-size: 16px; width: 100%; display: inline-block; }`;
  const row = (i: number) =>
    `<tr${i % 25 === 0 ? ' class="row-divider"' : ""}><td>${i}</td><td>${(i * 0.137).toFixed(3)}</td>` +
    `<td class="${i % 7 === 0 ? "max" : "min"}">${(i * -2.71).toFixed(2)}</td><td>${(i * 31.4).toFixed(1)}</td></tr>`;
  const wide = Array.from({ length: 13 }, (_v, k) => `<th>Shear Modulus ${k + 1}</th>`).join("");
  return `<!DOCTYPE html><html><head><title>Not printed</title><style>${css}</style></head><body>
<p style="text-align:center;font-size:30px">Gate Post Model Check</p>
<p>File Name: GatePostModel, Units: lb/ft<sup>3</sup> and kip-ft</p>
<h1 class="rep-page-header page-break-before">&nbsp;Table of Contents</h1><hr>
<div class="toc-row"><a href="#nodes">Nodal Results</a></div>
<div><span class="lc-subheading">Load Case: D</span></div>
<p>WARNING:<br>1) Buckling analysis accuracy reduced.</p>
<h1 id="nodes" class="rep-page-header page-break-before">&nbsp;Nodal Results</h1><hr>
<table class="job-result-table"><tr><th>ID</th><th>X</th><th>Y</th><th>Z</th></tr>${Array.from({ length: 34 }, (_v, i) => row(i + 1)).join("")}</table>
<div class="job-result-container"><span class="subheading">NODE TABLE (ft)</span>
<table class="job-result-table"><tr class="header-row"><th></th><th>X</th><th>Y</th><th>Z</th></tr><tr class="header-row"><th>ID</th><th>Coord</th><th>Coord</th><th>Coord</th></tr>${Array.from({ length: rows }, (_v, i) => row(i + 1)).join("")}</table></div>
<table class="job-result-table"><tr>${wide}</tr><tr>${Array.from({ length: 13 }, (_v, k) => `<td>${k * 1000 + 77}</td>`).join("")}</tr></table>
<p>no members are in compression.</p></div>
<h1 class="rep-page-header page-break-before">&nbsp;Screenshots</h1><hr>
<img class="shot" alt="shot.jpg" src=data:image/jpeg;base64,${jpeg}><p>shot.jpg</p>
</body></html>`;
}

test(
  "native renderer: a model report laid out with no browser, verified (task 19)",
  { timeout: TIMEOUT },
  async () => {
    const dir = join(work, "native-model");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Gate Post Model.html"), modelReport(400));
    const env = { ...process.env, S3D_RENDERER: "native" };
    const r = build(dir, { env });
    assert.equal(r.code, 0, tail(r.out));
    has(
      r.out,
      /native:\s+\d+ pages laid out in [\d.]+ s, no browser \(shrunk to fit: [\d.]+%\)/,
      /jpeg:\s+1 image\(s\) re-coded losslessly/,
      /removed:.*1 stray <\/div>/,
      /per-report: 1\/1/,
      /images:\s+1 of 1 identical to their sources/,
      /PASS/,
    );
    const styled = /styling:\s+(\d+) of (\d+) word/.exec(r.out);
    assert.ok(styled && styled[1] === styled[2] && Number(styled[1]) > 1000, "every word styled");
    hasNot(r.out, /Warning:/);
    const bytes = readFileSync(r.pdf);

    // The PDF itself: every font embedded and a Liberation face; every alpha state a page's content
    // uses defined in its resources (they were not, once: every zebra row would print opaque).
    const { PDFDocument, PDFName, PDFDict, PDFRawStream, PDFArray } = await import("pdf-lib");
    const { inflateSync } = await import("node:zlib");
    const doc = await PDFDocument.load(bytes);
    const fonts: string[] = [];
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (
        !(obj instanceof PDFDict) ||
        obj.get(PDFName.of("Type"))?.toString() !== "/FontDescriptor"
      )
        continue;
      fonts.push(String(obj.get(PDFName.of("FontName"))));
      assert.ok(obj.get(PDFName.of("FontFile2")), `${fonts.at(-1)} is not embedded`);
    }
    assert.ok(fonts.length >= 2, `fonts: ${fonts.join(", ")}`);
    for (const f of fonts) assert.match(f, /^\/Liberation(Sans|Mono|Serif)/, f);
    let alphaPages = 0;
    for (const page of doc.getPages()) {
      const contents = page.node.get(PDFName.of("Contents"));
      const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
      let ops = "";
      for (const ref of refs) {
        const s = doc.context.lookup(ref as never);
        if (s instanceof PDFRawStream) ops += inflateSync(s.contents).toString("latin1");
      }
      const used = new Set([...ops.matchAll(/\/(GS\d+) gs/g)].map((m) => m[1]));
      if (used.size > 0) alphaPages++;
      const gs = page.node.Resources()?.lookup(PDFName.of("ExtGState"));
      for (const name of used) {
        assert.ok(
          gs instanceof PDFDict && gs.get(PDFName.of(name)),
          `a page uses /${name} its resources do not define`,
        );
      }
    }
    assert.ok(alphaPages > 0, "no page drew the zebra rows' transparency");

    // The same document makes the same PDF: no render-time stamp.
    const again = build(dir, { env });
    assert.equal(again.code, 0, tail(again.out));
    assert.ok(Buffer.from(readFileSync(again.pdf)).equals(Buffer.from(bytes)), "two builds differ");

    // Page breaks (owner, 2026-11-11: "I agree with B"): a box that avoids breaks inside it moves
    // on when it does not fit the room left (Blink's rule), but no heading is left alone -- an h1,
    // or the subheading that opens such a box -- and a table's header rows keep with its first row.
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const read = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
    const pages: string[] = [];
    for (let p = 1; p <= read.numPages; p++) {
      const tc = await (await read.getPage(p)).getTextContent();
      pages.push(
        (tc.items as { str?: string }[])
          .map((i) => i.str ?? "")
          .join(" ")
          .replace(/\s+/g, " ")
          .trim(),
      );
    }
    for (const [p, t] of pages.entries()) {
      assert.doesNotMatch(
        t,
        /^(Table of Contents|Nodal Results|NODE TABLE \(ft\)|Screenshots)$/,
        `page ${p + 1} holds only a heading`,
      );
    }
    const sub = pages.findIndex((t) => t.includes("NODE TABLE (ft)"));
    assert.ok(sub >= 0, "the subheading was not printed");
    assert.match(
      pages[sub],
      /NODE TABLE \(ft\) X Y Z ID Coord Coord Coord 1 0\.137/,
      "heading, header rows and first row apart",
    );
    assert.ok(
      sub > pages.findIndex((t) => t.includes("Nodal Results ID")),
      "the box did not move on",
    );
    for (const [p, t] of pages.entries()) {
      assert.doesNotMatch(
        t,
        /(ID X Y Z|ID Coord Coord Coord)$/,
        `page ${p + 1} ends with a header row`,
      );
    }
  },
);

test("native renderer: a table's header rows keep with its first row (task 19)", async () => {
  // Where nothing moves a table on (it follows a box's kept opening text), its header rows could
  // land at a page's foot: at some length of that text below, they do -- and must move on with the
  // first row (owner, 2026-11-11: "I agree with B").
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const { renderDocument } = await import(
    pathToFileURL(join(ROOT, "src", "report_render.ts")).href
  );
  const { readRenderFonts } = await import(
    pathToFileURL(join(ROOT, "src", "report_runtime.ts")).href
  );
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const fonts = await readRenderFonts();
  let moved = 0;
  for (let lines = 40; lines <= 54; lines++) {
    core.resetBakeState();
    const src =
      "<html><head><style>body{font-family:Arial;font-size:16px;line-height:20px}" +
      ".box{page-break-inside:avoid} th,td{padding:2px}</style></head><body><div class=box>" +
      Array.from({ length: lines }, (_v, k) => `Lead line ${k + 1}<br>`).join("") +
      "<table><tr><th>Hd1</th><th>Hd2</th></tr><tr><th>Units</th><th>kN</th></tr>" +
      Array.from(
        { length: 30 },
        (_v, k) => `<tr><td>${k + 1}</td><td>${(k + 1) * 2.5}</td></tr>`,
      ).join("") +
      "</table></div></body></html>";
    const html = core.assembleDocument(
      [core.bakeBody(src, "r0-")],
      [core.bakeStyle(src, ".rs0", "r0-")],
      "",
    );
    const out = await renderDocument(html, fonts);
    assert.deepEqual(out.refused, [], `${lines} lines`);
    const read = await pdfjs.getDocument({ data: out.pdf as Uint8Array, verbosity: 0 }).promise;
    for (let p = 1; p <= read.numPages; p++) {
      const tc = await (await read.getPage(p)).getTextContent();
      const t = (tc.items as { str?: string }[])
        .map((i) => i.str ?? "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      assert.doesNotMatch(
        t,
        /(Hd1 Hd2|Units kN)$/,
        `${lines} lines: page ${p} ends with a header row`,
      );
      if (p > 1 && /^Hd1 Hd2 Units kN 1 2\.5/.test(t)) moved++;
    }
  }
  assert.ok(moved > 0, "no length put the header rows at a page's foot: the case was not made");
});

test("native renderer: what it cannot draw is refused, by name (task 19)", async () => {
  // A member report (maths, drawings) is outside the trial's subset: the build stops, and nothing
  // is given its final name.
  const dir = join(work, "native-refused");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "member_0_report.html"),
    readFileSync(join(SAMPLES, "member_0_report.html")),
  );
  const r = build(dir, { env: { ...process.env, S3D_RENDERER: "native" } });
  assert.notEqual(r.code, 0, tail(r.out));
  has(
    r.out,
    /native renderer refused \(S3D_RENDERER=native\):\s+member_0_report\.html\s+- /,
    /<svg>/,
  );
  assert.ok(!existsSync(r.pdf), "a PDF was given its final name");
  assert.ok(!existsSync(r.pdf.replace(/\.pdf$/, ".unverified.pdf")), "a PDF was written");

  // Each construct alone, through the renderer itself.
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const { renderDocument } = await import(
    pathToFileURL(join(ROOT, "src", "report_render.ts")).href
  );
  const { readRenderFonts } = await import(
    pathToFileURL(join(ROOT, "src", "report_runtime.ts")).href
  );
  const fonts = await readRenderFonts();
  const doc = (body: string, css = "") => {
    core.resetBakeState();
    const src = `<html><head><style>body{font-family:Arial} ${css}</style></head><body>${body}</body></html>`;
    return core.assembleDocument(
      [core.bakeBody(src, "r0-")],
      [core.bakeStyle(src, ".rs0", "r0-")],
      "",
    );
  };
  const plain = await renderDocument(doc("<p>Load 12.5 kN</p>"), fonts);
  assert.deepEqual(plain.refused, [], "a plain paragraph was refused");
  assert.ok(plain.pdf && plain.pages === 1);
  for (const [what, body, css, named] of [
    ["a float", "<p class=f>x</p>", ".f{float:left}", /float: left/],
    ["absolute positioning", "<p class=a>x</p>", ".a{position:absolute}", /position: absolute/],
    ["a list (its marker)", "<ul><li>one</li></ul>", "", /a list item/],
    ["a character no font has", "<p>荷重 12</p>", "", /U\+8377 .*no glyph/],
    ["text-transform", "<p class=t>x</p>", ".t{text-transform:uppercase}", /text-transform/],
    ["a background image", "<p class=b>x</p>", ".b{background:url(x.png)}", /a background image/],
  ] as const) {
    const out = await renderDocument(doc(body, css), fonts);
    assert.equal(out.pdf, null, `${what}: drawn`);
    assert.ok(
      out.refused.some((s: string) => named.test(s)),
      `${what}: not named (${out.refused.join("; ")})`,
    );
  }
});

/** A JPEG fixture with an EXIF APP1 segment carrying `orientation` (big-endian, IFD0, one tag). */
function jpegWithOrientation(orientation: number): string {
  const jpeg = readFileSync(join(ROOT, "tests", "jpeg", "ycc420.jpg"));
  const tiff = Buffer.from([
    0x4d,
    0x4d,
    0x00,
    0x2a,
    0x00,
    0x00,
    0x00,
    0x08, // MM, 42, IFD0 at 8
    0x00,
    0x01, // one entry
    0x01,
    0x12,
    0x00,
    0x03,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    orientation,
    0x00,
    0x00, // 0x0112 SHORT
    0x00,
    0x00,
    0x00,
    0x00, // no next IFD
  ]);
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, body.length + 2]), body]);
  return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]).toString("base64");
}

test("native renderer: what the T1-3 review found drawn wrong is refused, by name", async () => {
  // Each of these drew otherwise than Chrome WITHOUT a refusal, and most PASSED verification.
  // Refused, a report goes to Chrome under auto (today's output) or stops under native.
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const { renderDocument } = await import(
    pathToFileURL(join(ROOT, "src", "report_render.ts")).href
  );
  const { readRenderFonts } = await import(
    pathToFileURL(join(ROOT, "src", "report_runtime.ts")).href
  );
  const fonts = await readRenderFonts();
  const doc = (body: string, css = "") => {
    core.resetBakeState();
    const src = `<html lang="en"><head><style>body{font-family:Arial} ${css}</style></head><body>${body}</body></html>`;
    return core.assembleDocument(
      [core.bakeBody(src, "r0-")],
      [core.bakeStyle(src, ".rs0", "r0-")],
      "",
    );
  };
  const png = `data:image/png;base64,${BLACK_PNG}`;
  const cases: [string, string, string, RegExp][] = [
    [
      "the hidden attribute",
      "<p hidden>Superseded 1.42 FAILS</p>",
      "",
      /the hidden attribute on <p>/,
    ],
    [
      "a closed <details>",
      "<details><summary>Show</summary><p>2.26 kN</p></details>",
      "",
      /the element <details>/,
    ],
    [
      "a <select>",
      "<select><option>A</option><option selected>B</option></select>",
      "",
      /the element <select>/,
    ],
    ["an <input>", '<p>Load <input value="47.25 kN"></p>', "", /the element <input>/],
    ["a <canvas>", "<canvas>fallback 3.1</canvas>", "", /the element <canvas>/],
    ["<bdo dir>", '<p><bdo dir="rtl">A992</bdo></p>', "", /the element <bdo>/],
    [
      "a conditional @media",
      "<p class=g>Draft 98.6</p>",
      "@media (min-width:1px){.g{display:none}}",
      /a conditional @media rule/,
    ],
    ["a soft hyphen", "<p>Comb&#173;ination 12</p>", "", /the invisible character U\+00AD/],
    ["a zero-width space", "<p>Wid&#8203;th 12</p>", "", /the invisible character U\+200B/],
    ["white-space: pre", '<p style="white-space:pre">[1  000]</p>', "", /white-space: pre/],
    [
      "a forced break in a cell",
      '<table><tr><td><div>Mx 12.5</div><div style="page-break-before:always">My 99.1</div></td></tr></table>',
      "",
      /a forced page break inside a table cell/,
    ],
    [
      "a forced break in an inline box",
      '<p><span style="display:inline-block"><span style="display:block">a</span><span style="display:block;page-break-before:always">b</span></span></p>',
      "",
      /a forced page break inside an inline box/,
    ],
    [
      "a cell's vertical-align: top",
      '<table><tr><td style="vertical-align:top"><div>Fy 50.0</div></td><td>a<br>b<br>c</td></tr></table>',
      "",
      /vertical-align: top in a table cell/,
    ],
    [
      "a row's vertical-align: bottom",
      '<table><tr style="vertical-align:bottom"><td>x</td></tr></table>',
      "",
      /vertical-align: bottom in a table cell/,
    ],
    [
      "a nested superscript",
      "<p>10<sup>2<sup>3</sup></sup></p>",
      "",
      /a superscript or subscript inside another/,
    ],
    [
      "the keyword initial",
      '<p><b><span style="font-weight:initial">x</span></b></p>',
      "",
      /the keyword initial/,
    ],
    [
      "inherit on a background",
      '<div style="background-color:#f00"><p style="background-color:inherit">x</p></div>',
      "",
      /inherit on background-color/,
    ],
    ["a negative margin", '<p style="margin-left:-20px">x</p>', "", /a negative margin/],
    ["min-width", '<div style="min-width:300px">x</div>', "", /min-width: 300px/],
    ["max-width on a block", '<div style="max-width:50px">x</div>', "", /max-width on <div>/],
    [
      "box-sizing with a width",
      '<div style="box-sizing:border-box;width:100px;padding:10px">x</div>',
      "",
      /box-sizing: border-box with a set width/,
    ],
    [
      "an image's width in px",
      `<img src="${png}" width="100px">`,
      "",
      /the width="100px" attribute on <img>/,
    ],
    [
      "an installed font family",
      "<p class=v>x</p>",
      ".v{font-family:Verdana, Arial}",
      /the font family "verdana"/,
    ],
    [
      "an inline box in an inline box",
      '<p><span style="display:inline-block">a <span style="display:inline-block">b</span></span></p>',
      "",
      /an inline box inside another/,
    ],
    [
      "content past a page's foot",
      `<p>x</p><img src="${png}" style="display:block;page-break-before:always;margin-top:300px;width:10px;height:900px">`,
      "",
      /content past the foot of a page/,
    ],
    [
      "an unreadable data URI",
      '<img src="data:image/png,%E0%A4%A">',
      "",
      /an image whose data cannot be read/,
    ],
    [
      "an EXIF-turned JPEG",
      `<img src="data:image/jpeg;base64,${jpegWithOrientation(6)}">`,
      "",
      /a JPEG turned by its EXIF orientation \(6\)/,
    ],
    // Round 2: bypasses of round 1's refusals, and what round 1 still drew wrong.
    [
      "an upper-case keyword",
      '<p style="visibility:HIDDEN">Superseded 1.42</p>',
      "",
      /hidden text/,
    ],
    [
      "BORDER-BOX in capitals",
      '<div style="box-sizing:BORDER-BOX;width:100px;padding:9px">x</div>',
      "",
      /box-sizing: border-box/,
    ],
    ["a CSS escape", "<p class=e>x</p>", ".e{visibility:hidd\\65n}", /a CSS escape in visibility/],
    [
      "overflow clipping a sized box",
      '<div style="height:0;overflow:hidden">Draft 2.26 kN</div>',
      "",
      /overflow: hidden on a box with a set size/,
    ],
    ["zoom", '<p style="zoom:0.25">Capacity 3.75</p>', "", /zoom: 0\.25/],
    [
      "table-layout: fixed",
      '<table style="table-layout:fixed"><tr><td>x</td></tr></table>',
      "",
      /table-layout: fixed/,
    ],
    ["max-height on a block", '<div style="max-height:10px">x</div>', "", /max-height on <div>/],
    ["content on an element", '<p style="content:url(x.png)">x</p>', "", /content on <p>/],
    [
      "a set height on an inline box",
      '<p><span style="display:inline-block;height:0">x</span></p>',
      "",
      /a set height on an inline box/,
    ],
    [
      "an unknown named reference",
      "<p>Wid&ZeroWidthSpace;th 12</p>",
      "",
      /the character reference &ZeroWidthSpace;/,
    ],
    [
      "a tbody's vertical-align",
      "<table><tbody class=t><tr><td><div>Fy</div></td></tr></tbody></table>",
      ".t{vertical-align:top}",
      /vertical-align: top in a table cell/,
    ],
    [
      "a cell's baseline",
      '<table><tr><td style="vertical-align:baseline"><div>Fy</div></td></tr></table>',
      "",
      /vertical-align: baseline in a table cell/,
    ],
    [
      "an installed family off the old list",
      "<p class=v>x</p>",
      ".v{font-family:'Segoe UI Variable', Arial}",
      /the font family "segoe ui variable"/,
    ],
    [
      "an embedded web font",
      "<p class=v>x</p>",
      "@font-face{font-family:Lato;src:url(data:font/woff2;base64,AAAA)} .v{font-family:Lato, Arial}",
      /the font family "lato"/,
    ],
    [
      "a forced break before a cell's content",
      '<table><tr><td><div style="page-break-before:always">x</div></td></tr></table>',
      "",
      /a forced page break inside a table cell/,
    ],
    [
      "a row's forced break",
      '<table><tr><td>a</td></tr><tr style="break-before:page"><td>b</td></tr></table>',
      "",
      /a forced page break on a table row/,
    ],
    ["break-before: recto", '<p style="break-before:recto">x</p>', "", /break-before: recto/],
    [
      "a hidden cell",
      '<table><tr><td style="visibility:hidden;background:#f00">x</td></tr></table>',
      "",
      /visibility: hidden on a table cell/,
    ],
    ["a <blockquote>", "<blockquote>x</blockquote>", "", /the element <blockquote>/],
    ["an <abbr>", '<p><abbr title="x">kN</abbr></p>', "", /the element <abbr>/],
  ];
  const drawn: string[] = [];
  for (const [what, body, css, named] of cases) {
    let out: { pdf: Uint8Array | null; refused: string[] };
    try {
      out = await renderDocument(doc(body, css), fonts);
    } catch (e) {
      drawn.push(`${what}: threw ${(e as Error).message}`);
      continue;
    }
    if (out.pdf !== null || !out.refused.some((s: string) => named.test(s))) {
      drawn.push(`${what}: ${out.pdf ? "drawn" : out.refused.join("; ")}`);
    }
  }
  assert.deepEqual(drawn, [], "not refused by name");

  // Not over-refused: the same constructs written the way the renderer does draw them.
  for (const body of [
    `<p class=s>x</p><img src="${png}" width="100">`,
    "<p>10<sup>2</sup> and H<sub>2</sub>O</p>",
    "<table><tr><td><div>Fy 50.0</div></td><td>a<br>b</td></tr></table>",
    `<img src="data:image/jpeg;base64,${jpegWithOrientation(1)}">`,
    // Round 2's over-refusals, now drawn: a box-sizing reset with no size; a zero min-width in pt;
    // a value under `@media not all` (which never applies); an upper-case `ALWAYS` honoured.
    '<p class=r style="min-width:0pt">x</p><p class=n>Value 9.9</p><p style="page-break-before:ALWAYS">y</p>',
  ]) {
    const out = await renderDocument(
      doc(
        body,
        "@media print{.s{color:#103e50}} @media screen and (max-width:9px){.s{display:none}}" +
          " *{box-sizing:inherit} @media not all{.n{display:none}}",
      ),
      fonts,
    );
    assert.deepEqual(out.refused, [], body.slice(0, 60));
  }

  // Drawn as Chrome draws them (round 2), read back from the PDF: `&nbsp;` never breaks a line
  // ("1 000 kN" printed as three lines); a <template> prints nothing, whatever its CSS; a value
  // under `@media not all` is printed; `ALWAYS` breaks the page.
  const pdfjsText = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const linesOf = async (pdf: Uint8Array) => {
    const d = await pdfjsText.getDocument({ data: pdf, verbosity: 0 }).promise;
    const pages: { str: string; y: number }[][] = [];
    for (let p = 1; p <= d.numPages; p++) {
      const items = (await (await d.getPage(p)).getTextContent()).items as {
        str: string;
        transform: number[];
      }[];
      pages.push(items.filter((i) => i.str.trim()).map((i) => ({ str: i.str, y: i.transform[5] })));
    }
    return pages;
  };
  const nbsp = await renderDocument(
    doc('<div style="width:40px">Load 1&nbsp;000&nbsp;kN</div>'),
    fonts,
  );
  assert.deepEqual(nbsp.refused, []);
  const nbspItems = (await linesOf(nbsp.pdf as Uint8Array)).flat();
  const nbspYs = new Set(
    nbspItems.filter((i) => /1|000|kN/.test(i.str)).map((i) => i.y.toFixed(1)),
  );
  assert.equal(nbspYs.size, 1, `"1 000 kN" broken over ${nbspYs.size} lines`);
  const tpl = await renderDocument(
    doc("<p>Kept 4.4</p><template><p>Old 1.42</p></template>", "template{display:block}"),
    fonts,
  );
  const tplText = (await linesOf(tpl.pdf as Uint8Array))
    .flat()
    .map((i) => i.str)
    .join(" ");
  assert.match(tplText, /Kept 4\.4/);
  assert.doesNotMatch(tplText, /Old|1\.42|<p>/, "the template's markup printed");
  const notAll = await renderDocument(
    doc(
      "<p class=n>Value 9.9</p><p style='page-break-before:ALWAYS'>Next</p>",
      "@media not all{.n{display:none}}",
    ),
    fonts,
  );
  const notAllPages = await linesOf(notAll.pdf as Uint8Array);
  assert.match(notAllPages[0].map((i) => i.str).join(" "), /Value 9\.9/, "@media not all applied");
  assert.equal(notAllPages.length, 2, "ALWAYS did not break the page");

  // The language travels into the native PDF, as Chrome writes it.
  const plain = await renderDocument(doc("<p>Load 12.5 kN</p>"), fonts);
  const { PDFDocument, PDFName } = await import("pdf-lib");
  const lang = (await PDFDocument.load(plain.pdf as Uint8Array)).catalog.get(PDFName.of("Lang"));
  assert.equal(String(lang), "(en)");

  // A collapsed table at its minimum width (shrink-to-fit's): no cell's text reaches the next
  // column's (it overlapped by 2.1 pt when columns were sized from each cell's own border).
  const row = Array.from({ length: 10 }, () => "<td>WWWWWWWk</td>").join("");
  const wide = await renderDocument(
    doc(
      `<table class=t><tr>${row}</tr></table>`,
      ".t{border-collapse:collapse;border:12px solid #000} .t td{padding:0;border:1px solid #000}",
    ),
    fonts,
  );
  assert.deepEqual(wide.refused, []);
  // Measured from the text operators (pdf.js's text items join cells that touch): each show's start
  // from its text matrix, its end from its glyphs' advances.
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const read = await pdfjs.getDocument({ data: wide.pdf as Uint8Array, verbosity: 0 }).promise;
  const ops = await (await read.getPage(1)).getOperatorList();
  const { OPS } = pdfjs;
  let lm = [1, 0, 0, 1, 0, 0];
  let tx = 0;
  let size = 0;
  const shows: { x0: number; x1: number }[] = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i] as unknown[];
    if (fn === OPS.setFont) size = args[1] as number;
    else if (fn === OPS.setTextMatrix) {
      lm = [...(args[0] as number[])];
      tx = lm[4];
    } else if (fn === OPS.moveText) {
      lm[4] += (args[0] as number) * lm[0];
      lm[5] += (args[1] as number) * lm[3];
      tx = lm[4];
    } else if (fn === OPS.showText) {
      const x0 = tx;
      for (const g of args[0] as (number | { width: number } | null)[]) {
        if (typeof g === "number") tx -= (g / 1000) * size * lm[0];
        else if (g) tx += (g.width / 1000) * size * lm[0];
      }
      shows.push({ x0, x1: tx });
    }
  }
  shows.sort((a, b) => a.x0 - b.x0);
  assert.equal(shows.length, 10, `${shows.length} shows`);
  for (let k = 1; k < shows.length; k++) {
    assert.ok(
      shows[k - 1].x1 <= shows[k].x0 + 0.01,
      `cell ${k} ends at ${shows[k - 1].x1.toFixed(2)}, cell ${k + 1} starts at ${shows[k].x0.toFixed(2)}`,
    );
  }
});

test("the style check measures the print scale whatever the colours (2026-11-12)", async () => {
  // A report coloured throughout (#1c2533), printed one step off (#1c2633, within the colour
  // tolerance): the scale was measured only from words of EQUAL style, found none, fell back to 1,
  // and every size of a correct PDF failed. And an unmeasurable scale is said, never assumed.
  const style = await import(pathToFileURL(join(ROOT, "src", "report_style.ts")).href);
  const c = (r: number, g: number, b: number) => [r / 255, g / 255, b / 255];
  const w = (word: string, size: number, colour: number[]) => ({
    word,
    style: { bold: false, italic: false, colour, alpha: 1, size },
  });
  const source = ["Load", "Shear", "Moment"].map((x) => w(x, 13, c(0x1c, 0x25, 0x33)));
  const printed = ["Load", "Shear", "Moment"].map((x) => w(x, 9.75, c(0x1c, 0x26, 0x33)));
  assert.equal(style.printScale(source, printed), 0.75);
  assert.deepEqual(style.compareStyles(source, printed).problems, []);
  const unmeasured = style.compareStyles(
    [w("Load", 13, c(0, 0, 0)), w("Load", 20, c(0, 0, 0))],
    [w("Load", 9.75, c(0, 0, 0))],
  );
  assert.match(unmeasured.problems.join(" "), /scale could not be measured/);
});

test("native renderer: in-page links land on their targets (2026-11-12)", async () => {
  // 🔒 Owner, 2026-11-12: "The table of contents should have links to the content it is
  // showing." Inline links (SkyCiv's `.toc-row a`) and block ones (`a { display: block }`), each a
  // /Link annotation whose named destination is its target's page; a link to an element not drawn
  // keeps its annotation with no destination, as Chrome writes it.
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const { renderDocument } = await import(
    pathToFileURL(join(ROOT, "src", "report_render.ts")).href
  );
  const { readRenderFonts } = await import(
    pathToFileURL(join(ROOT, "src", "report_runtime.ts")).href
  );
  core.resetBakeState();
  const rows = (n: number) =>
    Array.from({ length: n }, (_v, i) => `<tr><td>N${i + 1}</td><td>${i * 0.5}</td></tr>`).join("");
  const src =
    "<html lang=en><head><style>body{font-family:Arial;color:#1c2533} h1{page-break-before:always}" +
    " .blk{display:block} .ib{display:inline-block;font-weight:bold}</style></head><body><p>Contents</p>" +
    '<div><a href="#nodes">Nodal Results</a></div><a class=blk href="#reactions">Support Reactions</a>' +
    '<div><a href="#gone">Superseded</a><span id="gone" style="display:none"></span></div>' +
    // SkyCiv's section subheadings are inline boxes (`span.subheading`): 240 of the 36ft
    // report's 261 links went nowhere until an inline box recorded its own target. And an inline
    // box inside a link is clickable too.
    '<div><a href="#loadcase">Load Case D</a></div><a href="#loadcase"><span class=ib>Go</span></a>' +
    `<h1 id="nodes">Nodal Results</h1><table>${rows(120)}</table>` +
    '<div><span id="loadcase" class=ib>Load Case D results</span></div>' +
    `<h1 id="reactions">Support Reactions</h1><table>${rows(20)}</table></body></html>`;
  const html = core.assembleDocument(
    [core.bakeBody(src, "r0-")],
    [core.bakeStyle(src, ".rs0", "r0-")],
    "",
  );
  const out = await renderDocument(html, await readRenderFonts());
  assert.deepEqual(out.refused, []);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const d = await pdfjs.getDocument({ data: out.pdf as Uint8Array, verbosity: 0 }).promise;
  const landed = new Map<string, string>();
  const count = new Map<string, number>();
  for (let p = 1; p <= d.numPages; p++) {
    for (const a of await (await d.getPage(p)).getAnnotations()) {
      count.set(String(a.dest), (count.get(String(a.dest)) ?? 0) + 1);
      const dest = typeof a.dest === "string" ? await d.getDestination(a.dest) : null;
      if (!dest) {
        landed.set(String(a.dest), "(none)");
        continue;
      }
      const page = await d.getPage((await d.getPageIndex(dest[0])) + 1);
      const items = (await page.getTextContent()).items as { str: string; transform: number[] }[];
      const near = items
        .filter((i) => i.str?.trim() && Math.abs(i.transform[5] - dest[3]) < 30)
        .map((i) => i.str)
        .join(" ");
      landed.set(String(a.dest), near);
    }
  }
  assert.match(landed.get("r0-nodes") ?? "", /Nodal Results/, "the inline link");
  assert.match(landed.get("r0-reactions") ?? "", /Support Reactions/, "the block link");
  assert.equal(landed.get("r0-gone"), "(none)", "a link to an element not drawn");
  assert.match(landed.get("r0-loadcase") ?? "", /Load Case D results/, "an inline box's target");
  assert.equal(count.get("r0-loadcase"), 2, "the inline box inside a link is not clickable");
  // The text's colour, exactly the source's: written to 0.01 a channel came out a step off
  // (#1c2533 printed #1c2633), and the style check found no word of equal style to measure from.
  const ops = await (await d.getPage(1)).getOperatorList();
  const fills = new Set<string>();
  for (let i = 0; i < ops.fnArray.length; i++) {
    if (ops.fnArray[i] === pdfjs.OPS.setFillRGBColor) fills.add(String(ops.argsArray[i][0]));
  }
  assert.ok(fills.has("#1c2533"), `fills: ${[...fills].join(", ")}`);
});

test("S3D_RENDERER takes auto, chrome or native, nothing else (task 19)", () => {
  const r = run([MAIN, join(work, "nowhere")], {
    env: { ...process.env, S3D_RENDERER: "browserless" },
  });
  assert.equal(r.code, 1, r.out);
  has(r.out, /S3D_RENDERER="browserless" is not "auto", "chrome" or "native"/);
  // Each accepted value gets past the setting (to the missing folder), in any case.
  for (const value of ["auto", "Chrome", " native ", ""]) {
    const ok = run([MAIN, join(work, "nowhere")], {
      env: { ...process.env, S3D_RENDERER: value },
    });
    assert.equal(ok.code, 1, ok.out);
    hasNot(ok.out, /is not "auto"/);
  }
});

test("assembleReports keeps each report's own index (task 19, target 1)", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const bodies = ["<p>a</p>", "<p>b</p>", "<p>c</p>"];
  const styles = [".rs0 p{color:red}", ".rs1 p{color:green}", ".rs2 p{color:blue}"];
  // The identity is assembleDocument, byte for byte (the reference hashes rest on it).
  assert.equal(
    core.assembleReports(bodies, styles, "/*m*/", [0, 1, 2]),
    core.assembleDocument(bodies, styles, "/*m*/"),
  );
  const part = core.assembleReports([bodies[2]], [styles[2]], "", [2]);
  assert.match(part, /<div class="report-sheet rs2"><p>c<\/p><\/div>/);
  assert.doesNotMatch(part, /rs0|rs1/);
  assert.throws(() => core.assembleReports(bodies, styles, "", [0, 1]), /3 bodies but 2 indices/);
});

/**
 * A report whose float the native renderer refuses (so Chrome draws it under `auto`), and which
 * Chrome paints before the heading above it: content order reads "Gust factor 0.85 | Wind Check".
 */
const FLOAT_REPORT =
  "<html><head><style>body{font-family:Arial;font-size:14px} .f{float:left}" +
  " .c{color:#b00000;font-weight:bold}</style></head><body><h1>Wind Check</h1>" +
  "<p class=f>Gust factor 0.85</p><p class=c>Design pressure 27.4 psf</p></body></html>";

/**
 * A report the native renderer would draw but for one list (its marker): under `auto` it goes to
 * Chrome. The list comes after the opening 40 characters, which locate the report in the PDF.
 */
const LIST_REPORT =
  "<html><head><style>body{font-family:Arial;font-size:14px}" +
  " .c{color:#b00000;font-weight:bold}</style></head><body><h1>Wind Check</h1>" +
  "<p class=c>Design pressure 27.4 psf on the windward wall</p>" +
  '<ul><li>Gust factor 0.85</li></ul><p><a href="#wind-end">See the summary</a></p>' +
  '<p><a href="#wind-gone">Superseded</a><span id="wind-gone" style="display:none"></span></p>' +
  '<p style="page-break-before:always" id="wind-end">Summary 27.4 psf</p></body></html>';

test(
  "auto: member reports by Chrome, a model report natively, joined and verified (task 19)",
  { timeout: TIMEOUT },
  async () => {
    // Four reports in three parts: Chrome (members 0 and 1: maths), native (the model report),
    // Chrome again (the list report, refused natively) -- the last a Chrome document of its own
    // whose report is rs3, so its scoped sheet must still match it (the styling check reads its
    // colour and weight).
    const dir = join(work, "auto-mixed");
    mkdirSync(dir, { recursive: true });
    for (const n of [0, 1]) {
      const name = `member_${n}_report.html`;
      writeFileSync(join(dir, name), readFileSync(join(SAMPLES, name)));
    }
    writeFileSync(join(dir, "Gate Post Model.html"), modelReport(120));
    writeFileSync(join(dir, "Wind Check.html"), LIST_REPORT);
    const env = { ...process.env };
    delete env.S3D_RENDERER; // auto is the default
    const r = build(dir, { env });
    assert.equal(r.code, 0, tail(r.out));
    has(
      r.out,
      /native:\s+\d+ pages laid out in [\d.]+ s, no browser.* -- Gate Post Model\.html/,
      /chrome:\s+Wind Check\.html -- the native renderer cannot draw it: .*a list item/,
      /chrome:\s+2 report\(s\), member_0_report\.html … member_1_report\.html -- 2 with maths/,
      /chrome:\s+1 report\(s\), Wind Check\.html -- 1 refused by the native renderer/,
      /parts:\s+3, joined in report order into one PDF/,
      // A link whose target Chrome does not print is named (round 2), not refused.
      /warning: a link to #r3-wind-gone goes nowhere/,
      /per-report: 4\/4/,
      /PASS/,
    );
    const styled = /styling:\s+(\d+) of (\d+) word/.exec(r.out);
    assert.ok(styled && styled[1] === styled[2], "a word not styled as its source");
    hasNot(r.out, /Warning:/);

    // The joined PDF: the catalog's language carried (Chrome's part says it), the reports in order.
    const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef } = await import("pdf-lib");
    const doc = await PDFDocument.load(readFileSync(r.pdf));
    assert.ok(doc.catalog.get(PDFName.of("Lang")), "the language was not carried");
    // An in-page link of a joined Chrome part still lands (T1-3 review: the catalog's /Dests was
    // left behind and every such link went dead): its named target is a page of THIS document.
    const pageRefs = doc.getPages().map((p) => p.ref.toString());
    const dests = doc.catalog.lookup(PDFName.of("Dests"));
    assert.ok(dests instanceof PDFDict, "no /Dests: the joined part's link targets were dropped");
    const linked = doc
      .getPages()
      .flatMap((p) => {
        const a = p.node.lookup(PDFName.of("Annots"));
        return a instanceof PDFArray ? a.asArray().map((x) => doc.context.lookup(x)) : [];
      })
      .flatMap((a) => (a instanceof PDFDict ? [a.get(PDFName.of("Dest"))] : []))
      .filter((d): d is typeof PDFName.prototype => d instanceof PDFName);
    assert.ok(linked.length > 0, "the link annotation is missing");
    // The native part's table-of-contents link (the model report, rs2) is carried too.
    assert.ok(
      linked.some((n) => n.decodeText() === "r2-nodes"),
      "the native report's table-of-contents link is missing",
    );
    for (const name of linked.filter((n) => n.decodeText() !== "r3-wind-gone")) {
      const target = dests.lookup(name);
      assert.ok(target instanceof PDFArray, `link ${name} has no target`);
      const page = target.get(0);
      assert.ok(page instanceof PDFRef && pageRefs.includes(page.toString()), `${name}: no page`);
    }
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const read = await pdfjs.getDocument({
      data: new Uint8Array(readFileSync(r.pdf)),
      verbosity: 0,
    }).promise;
    const pages: string[] = [];
    for (let p = 1; p <= read.numPages; p++) {
      const tc = await (await read.getPage(p)).getTextContent();
      pages.push((tc.items as { str?: string }[]).map((i) => i.str ?? "").join(" "));
    }
    const members = pages.flatMap((t, p) => (/MEMBER\s*#/.test(t) ? [p] : []));
    const model = pages.findIndex((t) => t.includes("Gate Post Model Check"));
    const wind = pages.findIndex((t) => t.includes("Wind Check"));
    assert.ok(members.length >= 2 && model > 0 && wind > 0, "a report is missing");
    assert.ok(
      (members.at(-1) as number) < model &&
        model < wind &&
        pages.at(-1)?.includes("Summary 27.4 psf") === true,
      `the reports are not in order: members ${members}, model ${model}, wind ${wind}`,
    );
  },
);

test(
  "a report whose float paints before its heading is still found by its opening (2026-11-12)",
  { timeout: TIMEOUT },
  async () => {
    // CSS paints a float before the flow's inline text, so Chrome writes "Gust factor 0.85" ahead
    // of the heading above it -- and draws it below the paragraph beside it, so top to bottom the
    // page reads "Wind Check · Design pressure · Gust factor": in neither order its source does.
    // The opening was looked for exactly: the per-report check could not run, and a correct PDF
    // FAILED. Now the same characters rearranged count. (The native renderer refuses the float, so
    // Chrome draws it under auto.)
    const dir = join(work, "float-opening");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "member_0_report.html"),
      readFileSync(join(SAMPLES, "member_0_report.html")),
    );
    writeFileSync(join(dir, "Wind Check.html"), FLOAT_REPORT);
    // A float AFTER the opening (T1-3 review): Chrome writes it ahead of the whole page's flow, so
    // the content order opens with text that is not the opening at all, and only the visual lines
    // find the report -- which the per-report check did not read.
    writeFileSync(
      join(dir, "Wind Check Late.html"),
      "<html><head><style>body{font-family:Arial;font-size:14px} .f{float:left}</style></head>" +
        "<body><h1>Snow Check</h1><p>Ground snow load for the gate post</p>" +
        "<p>Exposure factor 0.9 thermal 1.2</p><p class=f>Importance factor 1.1</p></body></html>",
    );
    const r = build(dir);
    assert.equal(r.code, 0, tail(r.out));
    has(r.out, /cannot draw it: .*float: left/, /per-report: 3\/3/, /PASS/);

    // The rule itself. The same characters rearranged, in either reading of the page itself; never
    // other characters: two reports exchanged still fail, and so does another report's opening.
    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    const V = String.fromCharCode(0x2029);
    const a =
      "<body><h1>Wind Check</h1><p>Gust factor 0.85</p><p>Design pressure 27.4 psf</p></body>";
    const b = "<body><h1>Snow Check</h1><p>Ground load 30 psf</p><p>Exposure factor 0.9</p></body>";
    const pageA = `Gust factor 0.85 Wind Check Design pressure 27.4 psf${V}Wind Check\nDesign pressure 27.4 psf Gust factor 0.85`;
    const pageB = `Snow Check Ground load 30 psf Exposure factor 0.9${V}Snow Check\nGround load 30 psf Exposure factor 0.9`;
    assert.deepEqual(core.findReportStarts([a, b], [pageA, pageB]).starts, [0, 1]);
    // Content order alone, and visual lines alone (the content order made unreadable).
    assert.deepEqual(core.findReportStarts([a], [pageA.split(V)[0]]).starts, [0]);
    assert.deepEqual(
      core.findReportStarts([a], [`x${V}Wind Check\nGust factor 0.85 Design pressure 27.4 psf`])
        .starts,
      [0],
    );
    // Whole blocks in another order, the last cut where the opening ends ("Gust factor" of
    // "Gust factor 0.85"): found.
    assert.deepEqual(core.findReportStarts([a], [`x${V}${pageA.split(V)[1]}`]).starts, [0]);
    const swapped = core.findReportStarts([a, b], [pageB, pageA]);
    assert.equal(swapped.starts, null);
    assert.match(swapped.reason, /exchanged or out of order/);
    // One character changed inside the opening is another opening: not found. (Past the opening's
    // 40 characters it is the word and number checks', as it always was.)
    assert.equal(core.findReportStarts([a], [pageA.replace(/Wind/g, "Wint")]).starts, null);
    assert.equal(core.findReportStarts([a], [pageB]).starts, null);
    // Not characters in any order (T1-3 review): two values swapped INSIDE a block -- the old rule
    // took them -- and two reports whose titles are anagrams, exchanged.
    const ratio = "<body><p>Allowable 25.0 ksi Actual 12.0 ksi Ratio 0.48</p></body>";
    assert.equal(
      core.findReportStarts([ratio], ["Allowable 12.0 ksi Actual 25.0 ksi Ratio 0.48"]).starts,
      null,
    );
    const col = (x: string, y: string) =>
      `<body><p>Column C${x} Level ${y} Check</p><p>Axial load 12.5 kip, capacity 40.2 kip</p></body>`;
    const pc = (x: string, y: string) =>
      `Column C${x} Level ${y} Check\nAxial load 12.5 kip, capacity 40.2 kip`;
    assert.deepEqual(
      core.findReportStarts([col("1", "2"), col("2", "1")], [pc("1", "2"), pc("2", "1")]).starts,
      [0, 1],
    );
    assert.equal(
      core.findReportStarts([col("1", "2"), col("2", "1")], [pc("2", "1"), pc("1", "2")]).starts,
      null,
    );
    // The per-report check reads the visual lines too: a report only they find is checked.
    const late =
      "<body><h1>Snow Check</h1><p>Ground snow load for the gate post</p><p>Importance 1.1</p></body>";
    const latePage = `Importance 1.1\nSnow Check\nGround snow load for the gate post${V}Snow Check\nGround snow load for the gate post\nImportance 1.1`;
    const each = core.compareEachReport([a, late], [pageA, latePage]);
    assert.ok(each.checked, each.reason);
    // Round 2: a short title, then a table header Chrome repeats at the top of every page. The
    // header alone (40+ characters, cut at the opening's end) counted as the report's start on
    // every page; the arrangement must hold the first block (the title).
    const hdr =
      "<tr><th>Member</th><th>Section</th><th>Axial force</th><th>Shear force</th><th>Utilization</th></tr>";
    const framed = `<body><h1>Frame</h1><table><thead>${hdr}</thead><tr><td>M1</td><td>1.2</td></tr></table></body>`;
    const head = "Member Section Axial force Shear force Utilization";
    assert.deepEqual(
      core.findReportStarts(
        [framed],
        [`Frame\n${head}\nM1 1.2`, `${head}\nM2 1.1`, `${head}\nM3 1.0`],
      ).starts,
      [0],
    );
    // Equal blocks are one kind: 20 rows of "OK" at a page's top end in well under a second
    // (the plain search tried every order: 8 took 4 s, 20 did not finish).
    const oks = `<body><h1>T</h1><table>${"<tr><td>OK</td></tr>".repeat(24)}</table></body>`;
    const t0 = performance.now();
    core.findReportStarts(
      [oks, "<body><h1>Another report 1.0</h1></body>"],
      [`T ${"OK ".repeat(24)}`, `${"OK ".repeat(20)}and then other text`],
    );
    assert.ok(performance.now() - t0 < 1000, `${(performance.now() - t0).toFixed(0)} ms`);
  },
);

test("an altered font stops a native build with a message, nothing deleted (T1-2)", () => {
  // A copy of the CLI with one byte appended to a shipped font: the hash check refuses it. It
  // crashed with a stack trace (found by npm:prove's native leg on an altered package).
  const copy = join(work, "altered-font");
  mkdirSync(copy, { recursive: true });
  cpSync(join(ROOT, "main.ts"), join(copy, "main.ts"));
  cpSync(join(ROOT, "package.json"), join(copy, "package.json"));
  cpSync(join(ROOT, "src"), join(copy, "src"), { recursive: true });
  cpSync(join(ROOT, "fonts"), join(copy, "fonts"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(copy, "node_modules"), "junction");
  appendFileSync(join(copy, "fonts", "liberation", "LiberationSans-Regular.ttf"), "x");
  const dir = join(work, "altered-font-input");
  mkdirSync(join(dir, "out"), { recursive: true });
  writeFileSync(join(dir, "gate_post_model.html"), modelReport(20));
  writeFileSync(join(dir, "out", "c.pdf"), "an earlier build's");
  const r = run([join(copy, "main.ts"), dir, join(dir, "out", "c.pdf")], {
    env: { ...process.env, S3D_RENDERER: "native" },
  });
  assert.equal(r.code, 1, r.out);
  has(
    r.out,
    /ERROR: the native renderer's fonts could not be read\.\s+The renderer's font LiberationSans-Regular\.ttf is not the one shipped/,
    /Reinstall the package/,
    /is from an earlier build/,
  );
  hasNot(r.out, /\bat (async )?\S+ \(|report_runtime\.ts:\d+/);
  assert.equal(readFileSync(join(dir, "out", "c.pdf"), "utf8"), "an earlier build's", "replaced");
});

test("native: reports joined, the same bytes every build (task 19)", { timeout: TIMEOUT }, () => {
  const dir = join(work, "native-joined");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "A Model.html"), modelReport(60));
  // Its own opening words: each report is found by them (findReportStarts).
  writeFileSync(
    join(dir, "B Model.html"),
    modelReport(90).replace("Gate Post Model Check", "Fence Post Model Check"),
  );
  const env = { ...process.env, S3D_RENDERER: "native" };
  const r = build(dir, { env });
  assert.equal(r.code, 0, tail(r.out));
  has(r.out, /parts:\s+2, joined/, /per-report: 2\/2/, /PASS/);
  hasNot(r.out, /chrome:/);
  const bytes = readFileSync(r.pdf);
  const again = build(dir, { env });
  assert.equal(again.code, 0, tail(again.out));
  assert.ok(Buffer.from(readFileSync(again.pdf)).equals(Buffer.from(bytes)), "two builds differ");
});

test(
  "a report without a member heading is found by its own opening (2026-11-11)",
  { timeout: TIMEOUT },
  async () => {
    // A SkyCiv model report ('36ftGatePostCheckCaseA SkyCiv Report.html') prints no "MEMBER # n
    // DESIGN REPORT": its first page is the one that OPENS with its own first printed words.
    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    const member = "<html><body><h2>MEMBER # 1 DESIGN REPORT</h2><p>Load 4.5</p></body></html>";
    const model =
      "<html><head><title>Not printed</title></head><body><h1>Gate Post Check Case A</h1>" +
      "<p>File Name: GatePost 12.75</p><p>Nodal Results 3.25</p></body></html>";
    const memberPage = "MEMBER #1 DESIGN REPORT Load 4.5";
    const modelPages = ["Gate Post Check Case A\nFile Name: GatePost 12.75", "Nodal Results 3.25"];
    const ok = core.compareEachReport([member, model], [memberPage, ...modelPages]);
    assert.ok(ok.checked, ok.reason);
    assert.deepEqual(
      core.findReportStarts([member, model], [memberPage, ...modelPages]).starts,
      [0, 1],
    );
    assert.deepEqual(
      ok.reports.map((r: { missingWords: string[] }) => r.missingWords),
      [[], []],
    );
    // Alone, too.
    assert.deepEqual(core.findReportStarts([model], modelPages).starts, [0]);
    // Its page lost: the model report's opening found nowhere -- not checked, named.
    const lost = core.compareEachReport([member, model], [memberPage, modelPages[1]]);
    assert.equal(lost.checked, false);
    assert.match(lost.reason, /1 report heading\(s\) and 0 report opening\(s\) on 1 page\(s\)/);
    // Its opening repeated at the top of a later page (a running title): two starts for one report.
    const twice = core.compareEachReport([model], [modelPages[0], `${modelPages[0]} 3.25`]);
    assert.equal(twice.checked, false);
    // Two heading-less reports exchanged: each page opens with the OTHER's words.
    const other = model.replace("Case A", "Case B").replace("12.75", "8.5");
    const swapped = core.compareEachReport(
      [model, other],
      [
        "Gate Post Check Case B\nFile Name: GatePost 8.5\nNodal Results 3.25",
        "Gate Post Check Case A\nFile Name: GatePost 12.75\nNodal Results 3.25",
      ],
    );
    assert.equal(swapped.checked, false);
    assert.match(swapped.reason, /exchanged or out of order/);
    // The head's <title> is not its opening: a page opening with it is not this report's.
    assert.equal(core.compareEachReport([model], ["Not printed Gate Post Check"]).checked, false);

    // Built: a member report and a heading-less one, every check cut at the right page.
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    const dir = join(work, "opening-starts");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "member_0_report.html"), sample);
    writeFileSync(join(dir, "Gate Post Check.html"), model);
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    has(r.out, /per-report: 2\/2 reports hold all their own words and numbers/, /PASS/);
  },
);

test("review 3, group E: every graphics and structure check can fail", async () => {
  // Two of the four checks verification.md lists had no failing case: deleting any of these lines
  // left every test green (2026-11-07 review). Each failure planted alone, on a clean observation.
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const expected = { words: new Set<string>(), numbers: new Set<string>(), expectedImages: 2 };
  const clean = {
    text: "MEMBER #1 DESIGN REPORT MEMBER #2 DESIGN REPORT",
    pages: 4,
    imagePaints: 2,
    diagramTitlePages: [1, 3],
    diagramAxisPages: [1, 3],
    headingPages: [1, 3],
    blankPages: [],
  };
  assert.deepEqual(core.compareAgainstPdf(expected, clean, 2).failures, [], "the clean case fails");
  for (const [what, change, failure] of [
    ["an image painted twice", { imagePaints: 3 }, /an image was split across a page break/],
    ["an image not painted", { imagePaints: 1 }, /fewer images drawn than the sources contain/],
    [
      "a diagram's axis on the next page",
      { diagramAxisPages: [1, 4] },
      /diagram split on page\(s\) 3/,
    ],
    ["a report's heading missing", { headingPages: [1] }, /report count does not match the source/],
    ["a blank page", { blankPages: [2] }, /blank/],
  ] as const) {
    const failures: string[] = core.compareAgainstPdf(
      expected,
      { ...clean, ...change },
      2,
    ).failures;
    assert.ok(
      failures.some((f) => failure.test(f)),
      `${what}: not failed (${failures.join("; ") || "no failure"})`,
    );
  }
  // The per-report check cannot segment a PDF whose headings do not match the sources -- and
  // says so (`checked: false`, which the CLI turns into a failure), instead of checking nothing.
  const src = (n: number) =>
    `<html><body><h2>MEMBER #${n} DESIGN REPORT</h2><p>x</p></body></html>`;
  for (const [what, pages] of [
    ["a heading missing", ["MEMBER #1 DESIGN REPORT x", "x"]],
    ["two headings on one page", ["MEMBER #1 DESIGN REPORT MEMBER #2 DESIGN REPORT x"]],
  ] as const) {
    const r = core.compareEachReport([src(1), src(2)], [...pages]);
    assert.equal(r.checked, false, `${what}: segmented anyway`);
    assert.match(r.reason, /report heading\(s\)/);
  }
});

test("review 3, group A: nothing is added, hidden or carried between reports", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const cfg = `<script>MathJax={tex2jax:{inlineMath:[['[mathin]','[mathin]']]}}</script>`;
  const doc = (body: string, head = "") =>
    `<html><head>${cfg}${head}</head><body>${body}</body></html>`;

  // 1. An undefined command is a failure, not red text counted as converted (`noundefined`).
  for (const tex of ["M_u = \\phiM_n", "x = \\foo + 2"]) {
    core.resetBakeState();
    const body: string = core.bakeBody(doc(`<p>[mathin]${tex}[mathin]</p>`), "r0-");
    assert.equal(core.mathStats.failed, 1, `${tex}: typeset as converted`);
    assert.ok(core.findLeftoverMath(body).length > 0, `${tex}: the guard passed it`);
  }

  // 2. A report's definitions do not reach the next report: report 1 bakes exactly as it does alone.
  const later = doc("<p>[mathin]\\phi \\cdot 12.5 \\color{mine}{x}[mathin]</p>");
  for (const earlier of [
    "\\renewcommand{\\phi}{0.9}",
    "\\def\\phi{0.9}",
    "\\let\\phi\\pi",
    "\\definecolor{mine}{rgb}{1,0,0}",
  ]) {
    core.resetBakeState();
    const alone: string = core.bakeBody(later, "r1-");
    const aloneFailed = core.mathStats.failed;
    core.resetBakeState();
    core.bakeBody(doc(`<p>[mathin]${earlier} y[mathin]</p>`), "r0-");
    const failedBefore = core.mathStats.failed;
    assert.equal(core.bakeBody(later, "r1-"), alone, `${earlier} changed the next report`);
    assert.equal(core.mathStats.failed - failedBefore, aloneFailed, `${earlier}: failures differ`);
  }
  //    ...and resetBakeState() clears them too (a second batch).
  core.resetBakeState();
  const fresh: string = core.bakeBody(later, "r1-");
  core.bakeBody(doc("<p>[mathin]\\renewcommand{\\phi}{0.9} y[mathin]</p>"), "r0-");
  core.resetBakeState();
  assert.equal(core.bakeBody(later, "r1-"), fresh, "resetBakeState kept a definition");

  // 3. CSS comments as CSS reads them: one that MENTIONS an at-rule removes nothing, `/*` in a
  //    string is text, and an unclosed one ends its own sheet.
  const mention = flat(
    // The ";" matters: the old at-rule pattern ate from inside the comment to the first one.
    core.bakeStyle(
      doc("", "<style>/* @import was here */ .x{a:1;} .hide{display:none}</style>"),
      ".rs0",
      "r0-",
    ),
  );
  assert.match(mention, /\.rs0 \.hide \{display:none\}/, "a rule after a comment naming @import");
  const quoted = flat(
    core.bakeStyle(
      doc("", `<style>.a::before{content:"/*"} .hide{display:none} /* c */</style>`),
      ".rs0",
      "r0-",
    ),
  );
  assert.match(quoted, /\.rs0 \.hide \{display:none\}/, `a rule after content:"/*"`);
  const unclosed = flat(
    core.bakeStyle(
      doc("", "<style>.a{b:1} /* open</style><style>.hide{display:none}</style>"),
      ".rs0",
      "r0-",
    ),
  );
  assert.match(unclosed, /\.rs0 \.hide/, "an unclosed comment swallowed the next sheet");
  assert.doesNotMatch(unclosed, /\/\*/, "a comment survived into the scoped sheet");
  //    @import with a ";" in its string is one at-rule, and no more.
  const imp = flat(
    core.bakeStyle(doc("", `<style>@import url("a;b.css"); .k{c:2}</style>`), ".rs0", "r0-"),
  );
  assert.equal(imp, ".rs0 .k {c:2}");

  // 4. A diagram's sheet applies to the whole report, as in HTML: hoisted only where nothing can
  //    tell, moved to the report's scoped sheet otherwise.
  const both = (src: string) => ({
    body: flat(core.bakeBody(src, "r0-")),
    style: flat(core.bakeStyle(src, ".rs0", "r0-")),
  });
  const two = both(
    doc(
      `<svg><style>.lbl{display:none} text{fill:white}</style><text class="lbl">a</text></svg ><p>x</p><svg><text class="lbl">b</text></svg>`,
    ),
  );
  assert.match(two.style, /\.rs0 \.lbl \{display:none\}/, "diagram 1's rule missed diagram 2");
  assert.doesNotMatch(two.body, /fill="white"|<style/, "hoisted onto diagram 2, or kept");
  const elsewhere = both(
    doc(`<svg><style>text{fill:red}</style><text>a</text></svg><svg><text>b</text></svg>`),
  );
  assert.match(elsewhere.style, /\.rs0 text \{fill:red\}/, "a <text> in another diagram");
  assert.doesNotMatch(elsewhere.body, /fill="red"/);
  const important = both(
    doc(`<svg><style>text{fill:red !important}</style><text style="fill:blue">t</text></svg>`),
  );
  assert.match(important.style, /\.rs0 text \{fill:red !important\}/, "!important lost");
  const rival = both(
    doc(`<svg><style>text{fill:red}</style><text>t</text></svg>`, "<style>*{fill:black}</style>"),
  );
  assert.match(rival.style, /\.rs0 text \{fill:red\}/, "a `*` rule would beat the attribute");
  const nested = both(
    doc(`<svg><svg><text>i</text></svg><style>text{fill:green}</style><text>o</text></svg>`),
  );
  assert.equal((nested.body.match(/fill="green"/g) ?? []).length, 2, "the outer diagram cut short");
  //    The template's own case -- one diagram, nothing competing -- is still hoisted.
  const one = both(
    doc(`<svg><style>text{fill:red}</style><text>t</text></svg>`, "<style>.q{fill:black}</style>"),
  );
  assert.match(one.body, /<text fill="red">/);
  assert.doesNotMatch(one.style, /text/);

  // 5. Ids in NESTED rules are renamed with the elements they select.
  const nest = flat(
    core.bakeStyle(
      doc(`<div id="notes"></div>`, "<style>.r{color:red; #notes{display:none}}</style>"),
      ".rs0",
      "r0-",
    ),
  );
  assert.match(nest, /#r0-notes \{display:none\}/, "a nested #id kept its old name");
  assert.match(nest, /color:red;/, "a declaration beside a nested rule was lost");

  // 6. Delimiters come from the scripts that run: not a commented-out config, and the last live
  //    config wins, as a later MathJax config overrides an earlier one.
  const live = "<script>MathJax={tex2jax:{inlineMath:[['@@','@@']]}}</script>";
  const old = "<!-- <script>MathJax={tex2jax:{inlineMath:[['%%','%%']]}}</script> -->";
  const opens = (head: string) =>
    core
      .parseDelimiters(`<html><head>${head}</head><body></body></html>`)
      .map((d: { open: string }) => d.open);
  assert.deepEqual(opens(old + live), ["@@"]);
  assert.deepEqual(opens(live + old), ["@@"]);
  assert.deepEqual(opens(`<noscript>${live.replace("@@','@@", "%%','%%")}</noscript>${live}`), [
    "@@",
  ]);
  assert.deepEqual(opens(live + live.replace("@@','@@", "##','##")), ["##"]);

  // 7. The reveal gate is opened by a script that runs, never by a commented-out one.
  core.resetBakeState();
  const gate = core.bakeStyle(
    "<html><head><style>.draft{visibility:hidden}</style><!-- <script>$('.draft').css('visibility','visible')</script> --></head><body></body></html>",
    ".rs0",
    "r0-",
  );
  assert.match(gate, /visibility:hidden/, "a commented-out script opened the gate");

  // 8. The reference guard reads comments as the parser ends them: `<!-->` hides no source id.
  const source = `<html><body><!--><svg><linearGradient id="g"></linearGradient><!-- c --><rect fill="url(#g)"/></svg></body></html>`;
  const brokenBody = `<svg><linearGradient id="r0-g"></linearGradient><rect fill="url(#g)"/></svg>`;
  assert.equal(
    core.findBrokenReferences([{ source, style: "", body: brokenBody, prefix: "r0-" }]).broken
      .length,
    1,
    "a broken reference excused by `<!-->`",
  );

  // 9. A report is read as the text a browser shows, or refused: not UTF-8, UTF-16, or another
  //    declared charset with bytes outside ASCII -- in a folder and in a zip.
  const enc = new TextEncoder();
  const latin = new Uint8Array([...enc.encode('<meta charset="windows-1252"><p>10 mm'), 0xb2]);
  const declaredOnly = enc.encode('<meta charset="windows-1252"><p>10 mm\u00b2</p>');
  for (const [what, bytes] of [
    ["a byte that is not UTF-8", latin],
    ["windows-1252 declared over UTF-8", declaredOnly],
    ["UTF-16", new Uint8Array([0xff, 0xfe, 0x3c, 0])],
  ] as const) {
    assert.throws(() => core.decodeReport(bytes, "m.html"), /m\.html/, `${what} was read`);
  }
  assert.equal(core.decodeReport(enc.encode("<p>10 mm\u00b2</p>"), "m.html"), "<p>10 mm\u00b2</p>");
  const ascii = '<meta charset="iso-8859-1"><p>ok</p>';
  assert.equal(
    core.decodeReport(enc.encode(ascii), "m.html"),
    ascii,
    "ASCII reads alike in any charset",
  );
  await assert.rejects(
    core.readZipReports(testZip([{ name: "member_1_report.html", data: latin }]), "pack.pdf"),
    /member_1_report\.html: is not valid UTF-8/,
  );

  // 10. The verification expects no column spec after `[t]`, and no reference's key.
  const words = (s: string) => [...core.extractSourceTokens([doc(s)]).words];
  //    (the content -- `a`, `x` -- is expected: single letters count since re-check 3 group A)
  assert.deepEqual(words("[mathin]\\begin{array}[t]{lcr} a \\end{array}[mathin]"), ["a"]);
  assert.deepEqual(words("[mathin]x \\label{eq:stress}[mathin] see \\eqref{eq:stress}").sort(), [
    "see",
    "x",
  ]);
  //     A definition's name and argument count are not expected; its body is (review 4, B1).
  assert.deepEqual(words("[mathin]\\newcommand{\\Mn}[1]{Moment}\\Mn{1}[mathin]"), ["moment"]);

  // 11. A "spinner" that draws an embedded image is content: kept by the bake, expected by the
  //     verification; the template's outside .gif spinner is still removed.
  const fig = doc(`<div id="loading"><img src="data:image/png;base64,iVBORw0KGgo="></div><p>t</p>`);
  core.resetBakeState();
  assert.match(core.bakeBody(fig, "r0-"), /data:image\/png/, "an embedded figure removed");
  assert.equal(core.extractSourceTokens([fig]).expectedImages, 1, "the verification cut it");
  const gif = doc(`<div id="loading"><img src="spinner.gif"></div><p>t</p>`);
  assert.doesNotMatch(core.bakeBody(gif, "r0-"), /spinner\.gif/, "the real spinner was kept");
  //     An id written inside another attribute is not the spinner's (the checker's half of #36).
  const title = doc(`<div title="see id=loading"><p>Kept 12.5</p></div>`);
  assert.ok(core.extractSourceTokens([title]).numbers.has("12.5"), "title= read as the id");
});

test("review 4: a report saved as .htm is refused by name, not left out", () => {
  const dir = control("control-custom-delimiters", join(work, "htm"));
  const report = readdirSync(dir).find((n) => n.endsWith(".html")) ?? "";
  writeFileSync(join(dir, "member_9_report.htm"), readFileSync(join(dir, report)));
  const r = run([MAIN, dir, join(work, "htm-out", "c.pdf")]);
  assert.equal(r.code, 1, r.out);
  has(r.out, /not a report name this tool reads/, /member_9_report\.htm/);
  hasNot(r.out, /Compiling/);
});

test(
  "review 4, group E: the runtime's exits, with a stand-in Chrome (POSIX)",
  {
    timeout: TIMEOUT,
    skip:
      process.platform === "win32"
        ? "a stand-in Chrome is a script run by its shebang, which Windows does not honour"
        : false,
  },
  async () => {
    // 1. The helpers of a browser that has exited are reaped with its process group: after the
    //    2 s grace they were left running. The helper here shares the parent's group, as Chrome's
    //    do (the review-3 case above detaches its helper into a group of its own).
    const rt = await import(pathToFileURL(join(ROOT, "src", "report_runtime.ts")).href);
    const parent = join(work, "group-helper.mjs");
    const pidFile = join(work, "group-helper.pid");
    writeFileSync(
      parent,
      `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";\n` +
        `const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], ` +
        `{ stdio: ["ignore", "ignore", "inherit"] });\n` +
        `writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); c.unref(); process.exit(0);\n`,
    );
    const r = await rt.runWithTimeout(process.execPath, [parent], 20_000);
    assert.deepEqual([r.code, r.timedOut], [0, false]);
    const helper = Number(readFileSync(pidFile, "utf8"));
    await new Promise((done) => setTimeout(done, 300));
    let alive = true;
    try {
      process.kill(helper, 0);
    } catch {
      alive = false;
    }
    if (alive) process.kill(helper, "SIGKILL");
    assert.ok(!alive, "a helper of the exited process was left running");

    // A stand-in "Chrome": this runtime, by shebang, given Chrome's arguments. S3D_STANDIN says
    // what it does -- "pdf" writes a real one-page PDF where --print-to-pdf= says, "none" writes
    // nothing, "fail" writes one and exits 1. Exit 0 otherwise.
    const { PDFDocument } = await import("pdf-lib");
    const page = await PDFDocument.create();
    page.addPage();
    const fixture = join(work, "standin-page.pdf");
    writeFileSync(fixture, await page.save());
    const standin = join(work, "standin-chrome.cjs");
    writeFileSync(
      standin,
      `#!${process.execPath}\nconst fs = require("node:fs");\n` +
        `const out = process.argv.find((a) => a.startsWith("--print-to-pdf="))?.slice(15);\n` +
        `const mode = process.env.S3D_STANDIN;\n` +
        `if (mode !== "none" && out) fs.writeFileSync(out, fs.readFileSync(${JSON.stringify(fixture)}));\n` +
        `process.exit(mode === "fail" ? 1 : 0);\n`,
    );
    chmodSync(standin, 0o755);
    const input = control("control-custom-delimiters", join(work, "standin"));
    const pdf = join(work, "standin-out", "c.pdf");
    const env = (mode: string) => ({ ...process.env, CHROME_PATH: standin, S3D_STANDIN: mode });
    const args = [MAIN, input, pdf, "--no-optimize", "--no-verify"];

    // 2. Exit 0 and no PDF: the sign of a CHROME_PATH naming a launcher, now said.
    const none = run(args, { env: env("none") });
    assert.equal(none.code, 1, tail(none.out));
    has(
      none.out,
      /Chrome produced no PDF \(exit status 0\)/,
      /must name the browser program itself/,
    );

    // 3. A PDF written and exit 1: refused (known-issues #76 listed this as reasoned only).
    const fail = run(args, { env: env("fail") });
    assert.equal(fail.code, 1, tail(fail.out));
    has(fail.out, /exited with status 1, so the PDF cannot be trusted/);
    hasNot(fail.out, /^Created /m);

    // 4. An interrupt during the final rename waits for it, and names the finished file: it used
    //    to clean up beside the rename -- the PDF it was moving deleted, "nothing was finished".
    //    The rename is slowed by a preload that marks its start.
    const preload = join(work, "slow-rename.cjs");
    writeFileSync(
      preload,
      `const fsp = require("node:fs/promises"); const fs = require("node:fs"); const real = fsp.rename;\n` +
        `fsp.rename = async (from, to) => { if (String(to).endsWith(${JSON.stringify(pdf)})) {\n` +
        `  fs.writeFileSync(${JSON.stringify(`${pdf}.renaming`)}, "");\n` +
        `  await new Promise((d) => setTimeout(d, 3000)); } return real(from, to); };\n` +
        `try { require("node:module").syncBuiltinESMExports(); } catch {}\n`,
    );
    rmSync(join(work, "standin-out"), { recursive: true, force: true });
    const child = spawn(
      process.execPath,
      [process.versions.bun ? "--preload" : "--require", preload, ...args],
      { cwd: ROOT, env: env("pdf"), stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const closed = new Promise<number | null>((done) => child.on("close", (c) => done(c)));
    for (let i = 0; i < 1200 && !existsSync(`${pdf}.renaming`); i++) {
      await new Promise((d) => setTimeout(d, 50));
    }
    if (!existsSync(`${pdf}.renaming`)) child.kill("SIGKILL"); // not left running (review 5)
    assert.ok(existsSync(`${pdf}.renaming`), `the final rename never started:\n${tail(out)}`);
    child.kill("SIGINT");
    const code = await closed;
    assert.equal(code, 130, tail(out));
    // (Worded since review 5: the hold now lasts to the end of the build.)
    has(out, /during the last step, which was finished first\. Given its final name:\s+\S*c\.pdf/);
    hasNot(out, /nothing was given its final name/);
    assert.ok(existsSync(pdf), "the PDF being renamed was lost to the cleanup");
    assert.ok(!existsSync(pdf.replace(/\.pdf$/, ".unverified.pdf")));
  },
);

test(
  "review 5, group B: interrupts and hang-ups end as they say (POSIX)",
  {
    timeout: TIMEOUT,
    skip:
      process.platform === "win32"
        ? "a stand-in Chrome is a script run by its shebang; Windows has no SIGHUP"
        : false,
  },
  async () => {
    // A stand-in Chrome (as in the review-4 test): "pdf" writes a one-page PDF; "slow" first
    // marks that it started, waits 6 s, then writes it.
    const { PDFDocument } = await import("pdf-lib");
    const page = await PDFDocument.create();
    page.addPage();
    const fixture = join(work, "r5-page.pdf");
    writeFileSync(fixture, await page.save());
    const standin = join(work, "r5-chrome.cjs");
    writeFileSync(
      standin,
      `#!${process.execPath}\nconst fs = require("node:fs");\n` +
        `const out = process.argv.find((a) => a.startsWith("--print-to-pdf="))?.slice(15);\n` +
        `const write = () => fs.writeFileSync(out, fs.readFileSync(${JSON.stringify(fixture)}));\n` +
        `if (process.env.S3D_STANDIN === "slow") {\n` +
        `  fs.writeFileSync(out + ".chrome-started", "");\n` +
        `  setTimeout(() => { write(); process.exit(0); }, 6000);\n` +
        `} else { write(); process.exit(0); }\n`,
    );
    chmodSync(standin, 0o755);
    const input = control("control-custom-delimiters", join(work, "r5-interrupt"));

    /** One build, `signal` sent once `marker` exists; a `preload` patches it first. */
    const interrupted = async (
      name: string,
      mode: string,
      signal: NodeJS.Signals,
      marker: (pdf: string) => string,
      preload?: (pdf: string) => string,
    ) => {
      const pdf = join(work, `r5-${name}`, "c.pdf");
      rmSync(join(work, `r5-${name}`), { recursive: true, force: true });
      const pre = join(work, `r5-${name}.cjs`);
      if (preload) writeFileSync(pre, preload(pdf));
      const child = spawn(
        process.execPath,
        [
          ...(preload ? [process.versions.bun ? "--preload" : "--require", pre] : []),
          MAIN,
          input,
          pdf,
          "--no-optimize",
          "--no-verify",
        ],
        {
          cwd: ROOT,
          env: { ...process.env, CHROME_PATH: standin, S3D_STANDIN: mode },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const closed = new Promise<number | null>((done) => child.on("close", (c) => done(c)));
      for (let i = 0; i < 1200 && !existsSync(marker(pdf)); i++) {
        await new Promise((d) => setTimeout(d, 50));
      }
      const reached = existsSync(marker(pdf));
      child.kill(reached ? signal : "SIGKILL");
      const code = await closed;
      assert.ok(reached, `${name}: the step to interrupt never came:\n${tail(out)}`);
      return { code, out, pdf, unverified: pdf.replace(/\.pdf$/, ".unverified.pdf") };
    };
    const slowly = (match: string, then: string) =>
      `const fsp = require("node:fs/promises"); const fs = require("node:fs");\n` +
      `const patch = (name) => { const real = fsp[name]; fsp[name] = async (...a) => {\n` +
      `  if (${match}) { fs.writeFileSync(MARK, ""); await new Promise((d) => setTimeout(d, 3000)); ${then} }\n` +
      `  return real(...a); }; };\n`;

    // 1. A final rename that FAILS while an interrupt is held: nothing is called complete, and
    //    the PDF it was moving is kept, not deleted ("this is complete" and the PDF gone, before).
    const failed = await interrupted(
      "rename-fails",
      "pdf",
      "SIGINT",
      (pdf) => `${pdf}.renaming`,
      (pdf) =>
        `const MARK = ${JSON.stringify(`${pdf}.renaming`)};\n` +
        slowly(
          `String(a[1]).endsWith(${JSON.stringify(pdf)})`,
          `throw Object.assign(new Error("EBUSY: held by the test"), { code: "EBUSY" });`,
        ) +
        `patch("rename"); try { require("node:module").syncBuiltinESMExports(); } catch {}\n`,
    );
    assert.equal(failed.code, 130, tail(failed.out));
    has(failed.out, /during the last step; nothing was given its final name/);
    hasNot(failed.out, /Given its final name:|this is complete/);
    assert.ok(
      !existsSync(failed.pdf) && existsSync(failed.unverified),
      "the moving PDF was deleted",
    );

    // 2. An interrupt AFTER the rename, during the cleanup: the named PDF is reported, not
    //    "nothing was finished".
    const after = await interrupted(
      "after-rename",
      "pdf",
      "SIGINT",
      (pdf) => `${pdf}.cleaning`,
      (pdf) =>
        `const MARK = ${JSON.stringify(`${pdf}.cleaning`)};\n` +
        slowly(`String(a[0]).includes("compiled_reports_")`, "") +
        `patch("rm"); try { require("node:module").syncBuiltinESMExports(); } catch {}\n`,
    );
    assert.equal(after.code, 130, tail(after.out));
    has(after.out, /Given its final name:\s+\S*c\.pdf/);
    assert.ok(existsSync(after.pdf));

    // 3–4. A hang-up, or an interrupt, while Chrome renders: Chrome is stopped and waited for, so
    //      no PDF appears after the build has ended (SIGHUP was not handled, and Chrome's own
    //      process group outlived the build's).
    for (const signal of ["SIGHUP", "SIGINT"] as const) {
      const r = await interrupted(
        `render-${signal}`,
        "slow",
        signal,
        (pdf) => `${pdf.replace(/\.pdf$/, ".unverified.pdf")}.chrome-started`,
      );
      assert.equal(r.code, 130, `${signal}:\n${tail(r.out)}`);
      has(r.out, new RegExp(`Interrupted \\(${signal}\\): nothing was given its final name`));
      await new Promise((d) => setTimeout(d, 7000)); // past the stand-in's own 6 s
      assert.ok(!existsSync(r.unverified), `${signal}: Chrome wrote its PDF after the build ended`);
    }
  },
);

test(
  "review 5, group B: report names, a folder in the way, the old font cache",
  {
    timeout: TIMEOUT,
  },
  async () => {
    // 1. `.shtml`, `.mhtml`, `.mht` are refused by name, as `.htm` is.
    const dir = control("control-custom-delimiters", join(work, "r5-names"));
    const report = readdirSync(dir).find((n) => n.endsWith(".html")) ?? "";
    for (const ext of ["shtml", "mhtml", "mht"]) {
      writeFileSync(join(dir, `member_9_report.${ext}`), readFileSync(join(dir, report)));
    }
    const names = run([MAIN, dir, join(work, "r5-names-out", "c.pdf")]);
    assert.equal(names.code, 1, names.out);
    has(names.out, /member_9_report\.shtml/, /member_9_report\.mhtml/, /member_9_report\.mht\b/);

    // 2. A folder at <out>.unverified.pdf is refused by name in a folder build, as in a zip build --
    //    not blamed on Chrome.
    const out = join(work, "r5-folder-out");
    mkdirSync(join(out, "c.unverified.pdf"), { recursive: true });
    const input = control("control-custom-delimiters", join(work, "r5-folder"));
    const f = run([MAIN, input, join(out, "c.pdf")]);
    assert.equal(f.code, 1, f.out);
    has(f.out, /A folder is where the build must write a file/, /c\.unverified\.pdf/);
    hasNot(f.out, /Chrome produced no PDF/);

    // 3. An earlier release's flat font cache is kept when the new cache cannot be written: it was
    //    deleted regardless, and the next offline build failed. The fonts come from the checkout's
    //    cache; the new cache's folder is blocked by a FILE of its name; the network fails.
    const fontsRoot = join(ROOT, ".mathjax-fonts");
    const versionDir = readdirSync(fontsRoot, { withFileTypes: true }).find(
      (e) => e.isDirectory() && /mathjax@/.test(e.name) && !e.name.startsWith("test-hook_"),
    );
    assert.ok(versionDir, "no versioned font cache in the checkout to copy (run a build first)");
    const cwd = join(work, "r5-fonts");
    mkdirSync(join(cwd, ".mathjax-fonts"), { recursive: true });
    const flat = readdirSync(join(fontsRoot, versionDir.name)).filter((n) => n.endsWith(".woff"));
    for (const n of flat) {
      writeFileSync(
        join(cwd, ".mathjax-fonts", n),
        readFileSync(join(fontsRoot, versionDir.name, n)),
      );
    }
    // The cache folder the TEST HOOK's fonts use (S3D_FONT_ORIGIN keeps them apart), blocked.
    writeFileSync(join(cwd, ".mathjax-fonts", `test-hook_${versionDir.name}`), "not a folder");
    const sample = control("control-custom-delimiters", join(work, "r5-fonts-in"));
    const r = await withFakeJsr(json({}, 500), (origin) =>
      runAsync([MAIN, sample, join(cwd, "o", "c.pdf")], {
        cwd,
        env: { ...process.env, S3D_FONT_ORIGIN: origin },
      }),
    );
    assert.equal(r.code, 0, tail(r.out));
    has(r.out, /used from the earlier release's cache, which is kept/);
    hasNot(r.out, /fonts were downloaded/);
    const left = readdirSync(join(cwd, ".mathjax-fonts")).filter((n) => n.endsWith(".woff"));
    assert.equal(left.length, flat.length, "the earlier release's fonts were deleted");
  },
);

test("review 4, group E: the browser example, driven in Chrome", { timeout: TIMEOUT }, async () => {
  // Chrome renders every build in this suite, and Bun is on every CI job: both required, so
  // this cannot pass by not running.
  const rt = await import(pathToFileURL(join(ROOT, "src", "report_runtime.ts")).href);
  const chrome = await rt.findChrome();
  assert.ok(chrome, "no Chrome or Edge on this machine");
  // The page imports a bundle built locally (git-ignored): built here, into the work folder.
  const bun = process.versions.bun ? process.execPath : "bun";
  const bundle = join(work, "browser-bundle.js");
  const b = spawnSync(
    bun,
    ["build", join(ROOT, "src", "report_core.ts"), "--target=browser", `--outfile=${bundle}`],
    { encoding: "utf8" },
  );
  assert.equal(b.status, 0, `the browser bundle did not build: ${b.stderr}`);
  const fresh = readFileSync(bundle, "utf8");
  // A bundle from before decodeReport: the export dropped from its final export list.
  const at = fresh.lastIndexOf("export {");
  const stale = fresh.slice(0, at) + fresh.slice(at).replace(/\n\s*decodeReport,?/, "");
  assert.notEqual(stale, fresh, "could not make a stale bundle");

  let served = fresh;
  const cfg = `<script>MathJax={tex2jax:{inlineMath:[['[mathin]','[mathin]']]}}</script>`;
  const files: Record<string, [string, string]> = {
    "/browser_example.html": [
      "text/html",
      readFileSync(join(ROOT, "tests", "browser_example.html"), "utf8"),
    ],
    "/ok_report.html": ["text/html", readFileSync(join(SAMPLES, "member_0_report.html"), "utf8")],
    "/bad_report.html": [
      "text/html",
      `<html><head>${cfg}</head><body><svg><style>.a{fill:red}<b>x</b></style><text class="a">t</text></svg></body></html>`,
    ],
  };
  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    if (path === "/report_core.browser.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(served);
    }
    const f = files[path];
    res.writeHead(f ? 200 : 404, { "content-type": f?.[0] ?? "text/plain" });
    res.end(f?.[1] ?? "");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // Started inside the try, so a failure starting them still closes the server (review 5).
  let profile = "";
  let browser: ReturnType<typeof spawn> | undefined;
  try {
    profile = mkdtempSync(join(tmpdir(), "s3d-cdp-"));
    browser = spawn(
      chrome,
      [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        ...(process.platform !== "win32" && process.getuid?.() === 0 ? ["--no-sandbox"] : []),
        "about:blank",
      ],
      { stdio: "ignore", detached: process.platform !== "win32" },
    );
    const portFile = join(profile, "DevToolsActivePort");
    for (let i = 0; i < 300 && !existsSync(portFile); i++)
      await new Promise((d) => setTimeout(d, 100));
    const port = readFileSync(portFile, "utf8").split("\n")[0];
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
      type: string;
      webSocketDebuggerUrl: string;
    }[];
    const target = targets.find((x) => x.type === "page");
    assert.ok(target, "no page target");
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done, fail) => {
      ws.onopen = done;
      ws.onerror = fail;
    });
    let next = 0;
    const pending = new Map<number, (v: unknown) => void>();
    ws.onmessage = (m) => {
      const msg = JSON.parse(String(m.data));
      pending.get(msg.id)?.(msg.result);
      pending.delete(msg.id);
    };
    const send = (method: string, params: object = {}) =>
      new Promise<unknown>((done) => {
        const id = ++next;
        pending.set(id, done);
        ws.send(JSON.stringify({ id, method, params }));
      });
    const evaluate = async (expression: string) =>
      (
        (await send("Runtime.evaluate", {
          expression,
          returnByValue: true,
          awaitPromise: true,
        })) as {
          result: { value: unknown };
        }
      ).result.value;
    const logUntil = async (re: RegExp) => {
      let log = "";
      for (let i = 0; i < 600; i++) {
        log = String(await evaluate(`document.getElementById("log")?.textContent ?? ""`));
        if (re.test(log)) return log;
        await new Promise((d) => setTimeout(d, 100));
      }
      assert.fail(`the log never matched ${re}:\n${log}`);
    };
    // Loaded: the module (deferred) has run by `complete`, so its click handler is in place.
    const open = async () => {
      await send("Page.navigate", { url: `${origin}/browser_example.html` });
      for (let i = 0; i < 600; i++) {
        const state = await evaluate(
          `location.pathname === "/browser_example.html" && document.readyState`,
        );
        if (state === "complete") return;
        await new Promise((d) => setTimeout(d, 100));
      }
      assert.fail("the browser example never finished loading");
    };
    const bake = (names: string) =>
      evaluate(
        `document.getElementById("files").value = ${JSON.stringify(names)}; ` +
          `document.getElementById("bake").click(); true`,
      );
    const previewText = () =>
      evaluate(`document.getElementById("preview").contentDocument.body?.innerText.length ?? 0`);

    // 1. A good bake fills the preview; a bake that THROWS is logged, and empties it -- it used
    //    to go unlogged, with the last good document still showing, ready to print.
    await open();
    await bake("ok_report.html");
    await logUntil(/Ready to print\./);
    assert.ok(Number(await previewText()) > 0, "the good bake drew nothing");
    await bake("bad_report.html");
    const refused = await logUntil(/REFUSING/);
    assert.match(refused, /holds markup/, "the thrown error was not logged");
    assert.equal(Number(await previewText()), 0, "the last good preview was left showing");
    assert.equal(await evaluate(`document.getElementById("print").disabled`), true);

    // 2. A bundle older than the page: the module never runs, and the log says to rebuild.
    served = stale;
    await open();
    await logUntil(/rebuild the bundle: bun run bundle:browser/);
    ws.close();
  } finally {
    if (browser?.pid !== undefined) {
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/pid", String(browser.pid), "/T", "/F"], { stdio: "ignore" });
      } else {
        try {
          process.kill(-browser.pid, "SIGKILL");
        } catch {
          // gone
        }
      }
    }
    server.closeAllConnections?.();
    await new Promise((done) => server.close(done));
    await new Promise((d) => setTimeout(d, 500));
    if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

/**
 * Each expression baked as its own report, in order, in a FRESH process: MathJax's `\unicode` font
 * cache lives as long as the process, so a check in this one would count other tests' reports.
 * Returns how many failed to typeset after each report (cumulative).
 */
function unicodeFailures(expressions: string[]): number[] {
  const script = join(work, "unicode-reports.mjs");
  writeFileSync(
    script,
    `const core = await import(${JSON.stringify(pathToFileURL(join(ROOT, "src", "report_core.ts")).href)});\n` +
      `const cfg = "<script>MathJax={tex2jax:{inlineMath:[['[mathin]','[mathin]']]}}</" + "script>";\n` +
      `const out = [];\n` +
      `for (const [i, tex] of ${JSON.stringify(expressions)}.entries()) {\n` +
      "  core.bakeBody('<html><head>' + cfg + '</head><body><p>[mathin]' + tex + '[mathin]</p></body></html>', 'r' + i + '-');\n" +
      `  out.push(core.mathStats.failed);\n}\nconsole.log(JSON.stringify(out));\n`,
  );
  const r = run([script]);
  assert.equal(r.code, 0, r.out);
  return JSON.parse(r.out.trim().split("\n").at(-1) ?? "[]");
}

test(
  "review 5, group E: the two inspection controls run, and say only what they should",
  { timeout: TIMEOUT },
  () => {
    // 1. verify-pdf-text prints counts, and page text only when asked (`--show-text`): page 1 of
    //    a real build is a client's project details, and it printed them unasked.
    const built = build(control("control-custom-delimiters", join(work, "r5-pdftext")));
    assert.equal(built.code, 0, tail(built.out));
    const tool = join(CONTROLS, "verify-pdf-text.ts");
    const quiet = run([tool, built.pdf]);
    assert.equal(quiet.code, 0, quiet.out);
    has(quiet.out, /pages: \d+/, /total extracted chars: \d+/, /report headings found: \d+/);
    hasNot(quiet.out, /page 1 sample/);
    const shown = run([tool, built.pdf, "--show-text"]);
    has(shown.out, /--- page 1 sample ---/);

    // 2. export-transcript: user and assistant text kept; reasoning left out; base64 data and
    //    images replaced; a long tool result clipped.
    const log = join(work, "r5-session.jsonl");
    const md = join(work, "r5-session.md");
    const msg = (type: string, content: unknown) => JSON.stringify({ type, message: { content } });
    writeFileSync(
      log,
      [
        msg("user", "Please check member 12."),
        msg("assistant", [
          { type: "thinking", thinking: "PRIVATE REASONING 4471" },
          { type: "text", text: "Checked." },
          { type: "tool_use", name: "Read", input: { file: "a.html" } },
        ]),
        msg("user", [
          { type: "tool_result", content: `${"word ".repeat(400)} ${"QUJD".repeat(100)}` },
          { type: "image", source: { data: "QUJD" } },
        ]),
        "not json",
      ].join("\n"),
    );
    const ex = run([join(CONTROLS, "export-transcript.ts"), log, md]);
    assert.equal(ex.code, 0, ex.out);
    has(ex.out, /turns:\s+3/);
    const text = readFileSync(md, "utf8");
    assert.match(text, /Please check member 12\./);
    assert.match(text, /\*\*→ Read\*\*/);
    assert.doesNotMatch(text, /PRIVATE REASONING/, "reasoning was exported");
    assert.match(text, /more characters omitted/, "a long result was not clipped");
    assert.doesNotMatch(text, /(?:QUJD){20}/, "base64 data was exported");
    assert.match(text, /image omitted/);
  },
);

test("class B: the verification checks values whole, not substrings", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const heading = "MEMBER # 1 DESIGN REPORT";
  const src = (body: string) => `<html><body><h2>${heading}</h2>${body}</body></html>`;
  /** What compareEachReport finds missing when the PDF page reads `pdf`. */
  const missing = (body: string, pdf: string) => {
    const r = core.compareEachReport([src(body)], [`${heading} ${pdf}`]).reports[0];
    return [...r.missingWords, ...r.missingNumbers];
  };

  // 1. A number is found only WHOLE: not inside a longer one, nor joined across cells.
  for (const [body, pdf, lost] of [
    ["phi = 0.9", "phi = 0.95", "0.9"],
    ["P = 125 kN", "P = 1250 kN", "125"],
    ["L = 25", "L = 125", "25"],
    ["F = 1,250", "F = 250", "1,250"],
    ["total 125", "total 12 5", "125"],
  ]) {
    assert.ok(missing(body, pdf).includes(lost), `${body} → ${pdf}: passed`);
  }
  // 2. Signs, separators and exponents are part of the number; a symbol is checked as one.
  for (const [body, pdf, lost] of [
    ["M = -12.5", "M = 12.5", "-12.5"],
    ["N = 1,000", "N = 1.000", "1,000"],
    ["e = 1.5e-3", "e = 1.5e3", "1.5e-3"],
    ["A = 4 mm²", "A = 4 mm³", "²"],
  ]) {
    assert.ok(missing(body, pdf).includes(lost), `${body} → ${pdf}: passed`);
  }
  //    ...and a correct one is still found: `−` (U+2212) is "-", a binary minus is no sign.
  assert.deepEqual(missing("M = -12.5", "M = −12.5"), []);
  assert.deepEqual(missing("[mathin]M_{p}-0.7[mathin]", "M p − 0.7"), []);
  // 3. Two-letter words, any script, and the glyph a TeX command prints.
  for (const [body, pdf, lost] of [
    ["Check: OK", "Check: NG", "OK"],
    ["load 12 kN", "load 12 mm", "kN"],
    ["[mathin]\\lambda_p = 3[mathin]", "φ p = 3", "λ"],
    ["x &le; 3", "x ≥ 3", "≤"],
  ]) {
    assert.ok(missing(body, pdf).includes(lost), `${body} → ${pdf}: passed`);
  }
  //    A command name is not a word, but the same word in prose still is.
  assert.ok(
    missing("<p>Max Moment</p>$$\\max(a)$$", "Moment").includes("max"),
    "prose Max unchecked",
  );
  assert.deepEqual(missing("$$\\max(a)$$", "max(a)"), []);
  // 4. Maths left as prose is unrendered LaTeX, whatever delimiter the bake failed to read.
  const residue = core.compareAgainstPdf(
    { words: new Set(), numbers: new Set(), expectedImages: 0 },
    {
      text: `${heading} F_y = 50 + k_{2}`,
      pages: 1,
      imagePaints: 0,
      diagramTitlePages: [],
      diagramAxisPages: [],
      headingPages: [1],
      blankPages: [],
    },
    1,
  );
  assert.ok(residue.failures.includes("unrendered LaTeX in the PDF"), "TeX residue passed");
  // 5. A definition with a token name blanks only its own `#N`, not every later `#7`.
  const bars = core.extractSourceTokens([src("$$\\newcommand\\Mn{M_n}$$ Use #7 bars and #9 ties")]);
  assert.ok(bars.numbers.has("7") && bars.numbers.has("9"), "later #N went unchecked");
  // 6. An id two reports' bakes share resolves to the first: the later reference is broken.
  const svg = `<svg><clipPath id="clip"></clipPath><rect clip-path="url(#clip)"/></svg>`;
  const shared = core.findBrokenReferences([
    { source: svg, style: "", body: svg, prefix: "r0-" },
    { source: svg, style: "", body: svg, prefix: "r1-" },
  ]);
  assert.deepEqual(shared.broken, [{ report: 1, target: "clip" }], "a shared id passed");
  const spaced = core.findBrokenReferences([
    {
      source: `<svg><use href=" #g"/></svg>`,
      style: "",
      body: `<svg><use href=" #g"/></svg>`,
      prefix: "r0-",
    },
  ]);
  assert.equal(spaced.references, 1, `href=" #g" was not counted`);
  // 7. Entities as a browser reads them: legacy names and numbers without ";", Latin-1 letters.
  assert.equal(core.decodeEntities("2 &times 3 &#53 caf&eacute;"), "2 × 3 5 café");
  // 8. What a browser never draws is never expected: a <template>, an SVG's <title> and <desc>.
  const inert = core.extractSourceTokens([
    src(
      "<template>Zorblaxian 41</template><svg><title>Tooltipword</title><desc>Descword</desc></svg>",
    ),
  ]);
  for (const w of ["zorblaxian", "tooltipword", "descword"]) {
    assert.ok(!inert.words.has(w), `${w} was expected`);
  }
  // 9. Pages before the first report's heading are its own.
  const early = core.compareEachReport([src("<p>Zorblaxian</p>")], ["Zorblaxian", `${heading}`])
    .reports[0];
  assert.deepEqual(
    early.missingWords,
    [],
    "content before the heading was attributed to no report",
  );
});

test("class B, iteration 2: lists, signs, units, split tokens, printed names", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const heading = "MEMBER # 1 DESIGN REPORT";
  const src = (body: string) => `<html><body><h2>${heading}</h2>${body}</body></html>`;
  const missing = (body: string, pdf: string) => {
    const r = core.compareEachReport([src(body)], [`${heading} ${pdf}`]).reports[0];
    return [...r.missingWords, ...r.missingNumbers];
  };
  // The body's numbers, the heading's "1" left out.
  const numbers = (body: string) =>
    [...core.extractSourceTokens([`<html><body>${body}</body></html>`]).numbers].sort();

  // 1. A comma after a decimal, or before fewer than three digits, separates: both arguments of
  //    `\max(96.982,50.675)` are checked (they were dropped), and a changed one is missing.
  assert.deepEqual(numbers("[mathin]\\max(96.982,50.675)[mathin]"), ["50.675", "96.982"]);
  assert.deepEqual(numbers("<p>(1,2)</p>"), ["1", "2"]);
  assert.deepEqual(numbers("<p>F = 1,250 and 12,300.5</p>"), ["1,250", "12,300.5"]);
  assert.ok(
    missing("<p>max(12.5,300.2)</p>", "max(12.5,300.9)").includes("300.2"),
    "a list's value passed",
  );
  assert.ok(missing("<p>a 12 b</p>", "a 12,300 b").includes("12"), "12 passed inside 12,300");
  assert.deepEqual(missing("<p>max(12.5,300.2) (1,2)</p>", "max(12.5,300.2) (1,2)"), []);
  // 2. A bare number is not found after a sign; a binary minus may stand anywhere; a signed number
  //    may print its minus spaced, as MathJax sets `M_{u} -0.537`.
  assert.ok(missing("<p>M = 12.5</p>", "M = -12.5").includes("12.5"), "12.5 passed as -12.5");
  assert.deepEqual(missing("<p>5-3</p>", "5-3"), []);
  assert.deepEqual(missing("[mathin]M_{u} -0.537[mathin]", "M u - 0.537"), []);
  // 3. A short word keeps its case (a unit's case is its meaning); capitals still find it.
  assert.ok(missing("<p>12 MN</p>", "12 mN").includes("MN"), "MN passed as mN");
  assert.ok(missing("<p>4 MPa</p>", "4 mPa").includes("MPa"), "MPa passed as mPa");
  assert.deepEqual(missing("<h3>Load in mm</h3>", "LOAD IN MM"), []);
  // 4. Bare sub/superscript marks are prose too: not "unrendered LaTeX". Braced ones still are.
  const residue = (text: string) =>
    core
      .compareAgainstPdf(
        { words: new Set(), numbers: new Set(), expectedImages: 0 },
        {
          text: `${heading} ${text}`,
          pages: 1,
          imagePaints: 0,
          diagramTitlePages: [],
          diagramAxisPages: [],
          headingPages: [1],
          blankPages: [],
        },
        1,
      )
      .failures.includes("unrendered LaTeX in the PDF");
  assert.equal(residue("area in m^2, x_1 and a_b"), false, "prose m^2 failed");
  assert.equal(residue("k_{2}"), true, "braced residue passed");
  // 5. A phrasing tag or a zero-width character inside a token does not split it.
  const joined = core.extractSourceTokens([src("<b>0</b>.95 <b>Ax</b>ial 12​.5")]);
  assert.ok(joined.numbers.has("0.95") && joined.numbers.has("12.5"), "a split number");
  assert.ok(joined.words.has("axial"), "a split word");
  assert.deepEqual(missing("<b>0</b>.95 <b>Ax</b>ial", "0.95 Axial"), []);
  // 6. A command that prints its name expects it; `^\circ` expects the ring MathJax prints.
  assert.ok(
    missing("[mathin]\\min(a,b)[mathin]", "max(a,b)").includes("min"),
    "\\min passed as max",
  );
  assert.ok(
    missing("[mathin]30^\\circ[mathin]", "30").includes("∘"),
    "the degree ring went unchecked",
  );
});

test("class B, re-check 2: every occurrence, no line-split words, capitals only in capitals", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const heading = "MEMBER # 1 DESIGN REPORT";
  const src = (body: string) => `<html><body><h2>${heading}</h2>${body}</body></html>`;
  const missing = (body: string, pdf: string) => {
    const r = core.compareEachReport([src(body)], [`${heading}\n${pdf}`]).reports[0];
    return [...r.missingWords, ...r.missingNumbers];
  };

  // 1. A value the source shows twice must be printed twice: one changed, one line deleted, one
  //    verdict flipped -- each passed while any one occurrence remained.
  assert.ok(
    missing("<p>a = 30.483</p><p>b = 30.483</p>", "a = 30.483\nb = 31.483").includes(
      "30.483 (1 of 2)",
    ),
    "a changed second occurrence passed",
  );
  assert.ok(
    missing("<p>Status PASS</p><p>Status PASS</p>", "Status PASS\nStatus FAIL").includes(
      "pass (1 of 2)",
    ),
    "a flipped verdict passed",
  );
  assert.deepEqual(missing("<p>a = 30.483</p><p>b = 30.483</p>", "a = 30.483\nb = 30.483"), []);
  // 2. One space may stand between a word's letters, a line break may not.
  assert.ok(missing("<p>12 kN</p>", "12 k\nN").includes("kN"), "kN split over two lines passed");
  // 3. Capitals stand in for a word only where the source had none and the line is all capitals.
  assert.ok(missing("<p>12 mN</p>", "Axial 12 MN").includes("mN"), "mN passed as MN");
  assert.ok(missing("<p>12 mm</p>", "Axial 12 MM").includes("mm"), "mm passed as MM");
  assert.deepEqual(missing("<h3>Load in mm</h3>", "LOAD IN MM"), []);
  // 4. Both sides counted by one matcher: the source's `t_{w}` prints "t w", which the PDF's
  //    matcher reads as "tw", so the source counts it too -- or one deleted "tw" hid in a surplus.
  assert.ok(
    missing("[mathin]t_{w}[mathin] <p>web tw</p>", "t w\nweb").includes("tw (1 of 2)"),
    "a deleted tw hid behind maths",
  );
  //    A Greek symbol does not touch a Latin word: MathJax prints `\phi P_{c}` as "ϕP c" -- the
  //    Greek letter against its operand, the script apart at its smaller size (the reader's text;
  //    the samples' `2\phi P_c` passes with single letters counted, re-check 3 group A).
  assert.deepEqual(missing("<p>Pc</p>[mathin]\\phi P_{c}[mathin]", "Pc\nϕP c"), []);
  //    A heading's own capitals are its own token's, not a lower-case word's set upper-case.
  assert.ok(
    missing(
      "<p>ratio of x</p><h3>POSITION OF Y</h3><p>areas of z</p>",
      "ratio of x\nPOSITION OF Y\nareas z",
    ).includes("of (1 of 2)"),
    "a heading's OF stood in for a lost of",
  );
  // 5. A deleted heading is no pass: the report cannot be found, and that is a failure.
  const lost = core.compareEachReport([src("<p>a = 30.483</p>")], ["a = 30.483"]);
  assert.equal(lost.checked, false, "a report with no heading was checked as whole");
});

test("class B, task 18 item 2: a number with its neighbours", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const heading = "MEMBER # 1 DESIGN REPORT";
  const src = (body: string) => `<html><body><h2>${heading}</h2>${body}</body></html>`;
  const missing = (body: string, pdf: string) => {
    const r = core.compareEachReport([src(body)], [`${heading}\n${pdf}`]).reports[0];
    return [...r.missingWords, ...r.missingNumbers];
  };
  // 1. The number was still there, so each of these passed: a unit, a relation, an operator, `%`.
  for (const [body, pdf, lost] of [
    ["<p>L = 12 m</p>", "L = 12 N", "12 m"],
    ["[mathin]30.483<\\lambda_{rf}[mathin]", "30.483 > λ rf", "30.483 <"],
    ["<p>12.5+3 = 15.5</p>", "12.5-3 = 15.5", "+ 3"],
    ["<p>Ratio 85%</p>", "Ratio 85", "85 %"],
  ]) {
    assert.ok(missing(body, pdf).includes(lost), `${body} → ${pdf}: passed`);
  }
  //    An empty cell's `-` is content too.
  assert.ok(
    missing("<table><tr><td>-</td><td>4471</td></tr></table>", "+ 4471").includes("-"),
    "an empty cell's - passed as +",
  );
  // 2. ...and a correct page still passes: a pair wrapped onto the next line, neighbours across
  //    elements in another order on the page, a signed number MathJax spaces as a binary minus.
  assert.deepEqual(missing("<p>AISC 360-16 LRFD</p>", "AISC 360-16\nLRFD"), []);
  //    (A row's last value and the NEXT row's label are no pair: the samples' "16 Shape".)
  assert.deepEqual(
    missing("<table><tr><td>16</td></tr><tr><td>Shape</td></tr></table>", "Shape\n16"),
    [],
  );
  assert.deepEqual(missing("[mathin]M_{u} -0.537 \\text{ kip}[mathin]", "M u - 0.537 kip"), []);
  // 3. A unit in a cell of its own pairs with the number in the cell before it: two rows' units
  //    exchanged keep every number and every unit, and passed.
  const rows = (a: string, b: string) =>
    `<table><tr><td>12</td><td>${a}</td></tr><tr><td>5</td><td>${b}</td></tr></table>`;
  assert.ok(
    missing(rows("m", "N"), "12 N\n5 m").includes("12 m"),
    "units exchanged between rows passed",
  );
  assert.deepEqual(missing(rows("m", "N"), "12 m\n5 N"), []);
});

/** A drawing with each kind of shape the SVG reader takes, for the group 8b tests. */
const PROBE_SVG = `<svg class="probe" viewBox="0 0 200 100" width="400" height="200" xmlns="http://www.w3.org/2000/svg">
<style>.probe .ticks path { stroke: #224466; }</style>
<g transform="translate(10,5) rotate(15)"><path d="M 11 13 l 50 0" stroke="#ff0000" stroke-width="3" fill="none"/></g>
<rect x="100" y="10" width="40" height="20" fill="#00ff00" stroke="#0000ff" stroke-width="2"/>
<rect x="150" y="10" width="30" height="20" rx="5" fill="#336699"/>
<circle cx="50" cy="70" r="15" fill="#123456"/>
<polyline points="150,60 170,80 190,60" fill="none" stroke="#654321"/>
<path d="M 100 90 A 20 10 0 0 1 140 90" fill="none" stroke="#abcdef"/>
<line x1="10" y1="95" x2="190" y2="95" stroke="#000" stroke-dasharray="2,4" stroke-width="0.5" stroke-opacity="0.5"/>
<line x1="20" y1="NaN" x2="20" y2="NaN" stroke="#000"/>
<g class="ticks"><path d="M 30 40 l 0 6" fill="none" stroke="black" stroke-width="1.5"/></g>
<defs><linearGradient id="probe-lin" x1="0" y1="0" x2="1" y2="0"><stop offset="0.2" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient>
<radialGradient id="probe-rad"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#000000"/></radialGradient>
<marker id="probe-arrow" markerWidth="4" markerHeight="4" refX="0" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 z" fill="#aa0000"/></marker></defs>
<rect x="10" y="28" width="30" height="8" fill="url(#probe-lin)"/>
<circle cx="120" cy="72" r="8" fill="url(#probe-rad)"/>
<line x1="20" y1="80" x2="60" y2="86" stroke="#333333" stroke-width="2" marker-end="url(#probe-arrow)"/>
<text x="100" y="50" font-size="10" text-anchor="middle">Zorblaxmiddle</text>
<text x="20" y="20" font-size="8" text-anchor="start">Zorblaxstart</text>
<text x="190" y="40" font-size="8" text-anchor="end">Zorblaxend</text>
<text x="0" y="0" font-size="8" text-anchor="middle" transform="translate(90,60) rotate(-90)">Zorblaxturned</text>
</svg>`;

test(
  "class B, task 18 group 8b: each drawing as its source draws it",
  { timeout: TIMEOUT },
  async () => {
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    // 1. The reader: shapes in their own coordinates, transforms composed, dashes cut, a line with
    //    no length dropped, the cascade (an outer descendant rule, `!important`, inline style).
    const read = svgs.readSvg(
      PROBE_SVG,
      '.probe rect { stroke-width: 4 } .probe circle[r="15"] { fill: #010203 !important }',
    );
    const kinds = read.shapes.map((s: { what: string }) => s.what);
    assert.deepEqual(kinds, [
      "path",
      "rect",
      "rect",
      "circle",
      "polyline",
      "path",
      "line",
      "line",
      "path",
      // the gradient fills, the marked line, and its marker's own shape after it
      "rect",
      "circle",
      "line",
      "path",
    ]);
    assert.equal(read.shapes[9].fillGradient?.stops.length, 2, "a two-stop gradient");
    assert.equal(read.shapes[10].fillGradient?.kind, "radial");
    assert.deepEqual(
      read.shapes[12].fill.map((c: number) => Math.round(c * 255)),
      [0xaa, 0, 0],
      "the marker's shape",
    );
    assert.equal(read.labels.length, 4);
    assert.deepEqual(read.unread, []);
    const tick = read.shapes[8];
    assert.deepEqual(
      tick.stroke.map((c: number) => Math.round(c * 255)),
      [0x22, 0x44, 0x66],
      "the drawing's own rule",
    );
    assert.equal(read.shapes[1].strokeWidth, 4, "an outer descendant rule");
    assert.deepEqual(
      read.shapes[3].fill.map((c: number) => Math.round(c * 255)),
      [1, 2, 3],
      "!important",
    );
    assert.ok(read.shapes[6].dashed.length > 20, "a dashed line cut into its dashes");
    //    What it does not read is named, never passed.
    // (A marker or a gradient is read since 8b, a <pattern> since 8g, a mask since 8h, a filter
    // since 8i, a switch and a foreignObject since 8j, every filter primitive since 8k; a CSS
    // filter function and an outside image -- the build embeds one first, since #108 -- are not.)
    const odd = svgs.readSvg(
      `<svg><path d="M0 0L9 9" stroke="#000" filter="blur(2px)"/><image width="9" height="9" href="x.png"/></svg>`,
    );
    assert.equal(odd.unread.length, 2, JSON.stringify(odd.unread));

    // 2. The matcher, against paths drawn as Chrome draws them: each shape in its own coordinates
    //    under its transform times one base; a fill, then its stroke; labels at their anchors.
    const base = [2.25, 0, 0, -2.25, 150, 700];
    const build = (r: typeof read) => {
      const vectors: unknown[] = [];
      let order = 0;
      for (const s of r.shapes) {
        const m = svgs.mul(s.e, base);
        // A stroke with no length draws nothing (the NaN line), as in Chrome.
        const draws = s.dashed.some((l: { points: number[][] }) =>
          l.points.some(
            (p, k) => k > 0 && Math.hypot(p[0] - l.points[k - 1][0], p[1] - l.points[k - 1][1]) > 0,
          ),
        );
        if (s.fill)
          vectors.push({
            page: 1,
            order: order++,
            fill: s.fill,
            stroke: null,
            fillAlpha: s.fillAlpha,
            strokeAlpha: 1,
            lineWidth: 1,
            lines: s.lines,
            m,
          });
        // A gradient fill as Chrome writes it: a shading in the gradient's own space, its matrix
        // that space to the page (the shape's bounding box, its transform, then the shape's).
        if (s.fillGradient) {
          const g = s.fillGradient;
          const xs = s.lines.flatMap((l: { points: number[][] }) => l.points.map((p) => p[0]));
          const ys = s.lines.flatMap((l: { points: number[][] }) => l.points.map((p) => p[1]));
          const [bx, by] = [Math.min(...xs), Math.min(...ys)];
          const box = [Math.max(...xs) - bx, 0, 0, Math.max(...ys) - by, bx, by];
          const matrix = svgs.mul(svgs.mul(g.transform, box), m);
          const stops = g.stops.map((st: { offset: number; colour: number[] }) => [
            st.offset,
            `#${st.colour
              .map((c) =>
                Math.round(c * 255)
                  .toString(16)
                  .padStart(2, "0"),
              )
              .join("")}`,
          ]);
          const [a, b, c, d, e] = g.geometry;
          const ir =
            g.kind === "linear"
              ? ["RadialAxial", "axial", null, stops, [a, b], [c, d], null, null]
              : ["RadialAxial", "radial", null, stops, [d, e], [a, b], 0, c];
          vectors.push({
            page: 1,
            order: order++,
            fill: null,
            stroke: null,
            fillAlpha: s.fillAlpha,
            strokeAlpha: 1,
            lineWidth: 1,
            lines: s.lines,
            m,
            fillShading: { ir, matrix },
          });
        }
        if (s.stroke && draws) {
          vectors.push({
            page: 1,
            order: order++,
            fill: null,
            stroke: s.stroke,
            fillAlpha: 1,
            strokeAlpha: s.strokeAlpha,
            lineWidth: s.strokeWidth,
            lines: s.dashed,
            m,
          });
        }
      }
      const runs = r.labels.map(
        (l: {
          text: string;
          x: number;
          y: number;
          anchor: string;
          size: number;
          e: number[];
          fill?: number[] | null;
          weight?: number;
          italic?: boolean;
        }) => {
          const m = svgs.mul(l.e, base);
          const width = l.text.length * l.size * 0.5 * Math.hypot(m[0], m[1]);
          const len = Math.hypot(m[0], m[1]);
          const [dx, dy] = [m[0] / len, m[1] / len];
          const [ax, ay] = [m[0] * l.x + m[2] * l.y + m[4], m[1] * l.x + m[3] * l.y + m[5]];
          const f = l.anchor === "middle" ? 0.5 : l.anchor === "end" ? 1 : 0;
          // Drawn as Chrome draws it (group 9): Arial in the label's weight, style and fill.
          const bold = (l.weight ?? 400) >= 600 ? "Bold" : "";
          const face = `Arial-${bold}${l.italic ? "Italic" : ""}MT`.replace("Arial-MT", "ArialMT");
          return {
            page: 1,
            text: l.text,
            x: ax - dx * width * f,
            y: ay - dy * width * f,
            width,
            size: l.size * len,
            dx,
            dy,
            styles: [
              {
                font: `AAAAAA+${face}`,
                fill: l.fill ?? [0, 0, 0],
                alpha: 1,
                mode: 0,
                size: l.size * len,
              },
            ],
          };
        },
      );
      return { vectors, runs };
    };
    // The planted edits reach into loosely shaped data.
    type Plain = Record<string, unknown>;
    type Drawn = { vectors: Plain[]; runs: Plain[] };
    const check = (r: typeof read, edit: (v: Drawn) => void = () => {}) => {
      const drawn = build(r);
      edit(drawn as unknown as Drawn);
      return svgs.compareSvg(r, drawn.vectors, drawn.runs, new Set()).problems as string[];
    };
    assert.deepEqual(check(read), [], "the drawing as Chrome draws it");
    // 3. ...and each way a drawing can be drawn otherwise FAILS, by name.
    const fails = (what: string, edit: (v: Drawn) => void, pattern: RegExp) => {
      const problems = check(read, edit);
      assert.ok(
        problems.some((p) => pattern.test(p)),
        `${what} passed: ${JSON.stringify(problems)}`,
      );
    };
    fails(
      "a colour changed",
      (d) => (d.vectors[1].fill = [1, 0, 1]),
      /fill #ff00ff, #00ff00 in its source/,
    );
    fails("a shape lost", (d) => d.vectors.splice(4, 1), /not drawn as in its source/);
    fails(
      "a shape added",
      (d) =>
        d.vectors.splice(3, 0, {
          ...d.vectors[3],
          order: 2.5,
          lines: [
            {
              points: [
                [0, 0],
                [5, 5],
              ],
              closed: false,
            },
          ],
        }),
      /path\(s\) drawn among its shapes/,
    );
    fails(
      "a shape moved",
      (d) => {
        d.vectors[5].m = svgs.mul([1, 0, 0, 1, 12, 0], d.vectors[5].m);
      },
      /not drawn as in its source/,
    );
    fails(
      "a stroke thinned",
      (d) => (d.vectors[0].lineWidth = 1),
      /stroke 1\.00 wide, 3 in its source/,
    );
    fails(
      "a fainter stroke",
      (d) => {
        (d.vectors.find((v) => v.strokeAlpha === 0.5) as Plain).strokeAlpha = 0.9;
      },
      /opacity 0\.90, 0\.50 in its source/,
    );
    fails(
      "a label moved",
      (d) => {
        d.runs[0].x = (d.runs[0].x as number) + 30;
      },
      /the label "Zorblaxmiddle" not where its source puts it/,
    );
    // A gradient's colours changed (its stops swapped), and a gradient drawn as a flat colour.
    fails(
      "a gradient's stops changed",
      (d) => {
        type Shading = { ir: unknown[]; matrix: number[] };
        const v = d.vectors.find(
          (x) => (x.fillShading as Shading | undefined)?.ir[1] === "axial",
        ) as Plain;
        const s = v.fillShading as Shading;
        v.fillShading = { ...s, ir: [...s.ir] };
        (v.fillShading as Shading).ir[3] = [
          [0.2, "#0000ff"],
          [1, "#ff0000"],
        ];
      },
      /fill gradient #[0-9a-f]{6} at/,
    );
    fails(
      "a gradient drawn flat",
      (d) => {
        const v = d.vectors.find(
          (x) => (x.fillShading as { ir: unknown[] } | undefined)?.ir[1] === "radial",
        ) as Plain;
        delete v.fillShading;
        v.fill = [0.5, 0.5, 0.5];
      },
      /not drawn as in its source|drawn without its gradient/,
    );

    // 4. End to end: Chrome draws the probe as its source draws it -- with the report's own
    //    stylesheet restyling it, read as a browser reads it -- and a rule the reader cannot match
    //    that could restyle the drawing is refused by name.
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    const plant = (what: string, head: string) => {
      const dir = join(work, `task18-8b-${what.replace(/\W+/g, "-")}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "member_0_report.html"),
        sample
          .replace(/<\/head>/i, () => `${head}</head>`)
          .replace(/<\/body>/i, () => `${PROBE_SVG}</body>`),
      );
      return run([MAIN, dir, join(dir, "out", "c.pdf")]);
    };
    const plain = plant("as drawn", "");
    assert.equal(plain.code, 0, tail(plain.out));
    const styled = plant(
      "restyled",
      "<style>.probe polyline { stroke: #00aa00; stroke-width: 2 }</style>",
    );
    assert.equal(styled.code, 0, tail(styled.out));
    // A :has() rule (read since 8k) restyles groups whose own paths keep their stroke -- and not a
    // marker's arrow, whose content the reader walks as a group (it did, and the build FAILED).
    const hasRule = plant("a has rule", "<style>.probe g:has(path) { stroke: #00aa00 }</style>");
    assert.equal(hasRule.code, 0, tail(hasRule.out));
    // (`:nth-child(... of S)` is not read.)
    const unknown = plant(
      "an unread rule",
      "<style>.probe path:nth-child(2 of .x) { stroke: #00aa00 }</style>",
    );
    assert.equal(unknown.code, 1, tail(unknown.out));
    has(
      unknown.out,
      /drawing 2 -- the style rule ".probe path:nth-child\(2 of \.x\)" is not verified/,
    );
  },
);

// Group 8d: what the drawing check read without -- clips (a clip path, its units and rule, a CSS
// shape on the stroke box, a marker's and a nested drawing's viewport, a shape clipped away),
// the fill rule, paint order, cap, join, miter limit; and colours by name, hsl() and alpha.
const PROBE_8D = `<svg viewBox="0 0 200 100" width="400" height="200" xmlns="http://www.w3.org/2000/svg">
<defs><clipPath id="d8-c"><circle cx="40" cy="30" r="20"/></clipPath>
<clipPath id="d8-box" clipPathUnits="objectBoundingBox"><rect x="0" y="0" width="0.5" height="1"/></clipPath>
<marker id="d8-m" markerWidth="4" markerHeight="4" refX="2" refY="2"><circle cx="2" cy="2" r="3" fill="#aa0000"/></marker></defs>
<rect x="10" y="10" width="60" height="40" fill="#008800" clip-path="url(#d8-c)"/>
<rect x="80" y="10" width="30" height="20" fill="darkslategray" stroke="#000088" stroke-width="4" style="clip-path: circle(8px at 15px 10px)"/>
<path d="M140,10 L170,90 L100,40 L180,40 L110,90 Z" fill="rgba(0,0,136,0.5)" fill-rule="evenodd"/>
<rect x="20" y="60" width="40" height="20" fill="hsl(120, 100%, 25%)" stroke="#000088" stroke-width="6" paint-order="stroke"/>
<polyline points="70,90 90,60 110,90" fill="none" stroke="#000088" stroke-width="4" stroke-linejoin="round" stroke-linecap="square"/>
<polyline points="120,95 140,70 160,95" fill="none" stroke="#000088" stroke-width="4" stroke-miterlimit="1.5"/>
<line x1="170" y1="60" x2="190" y2="60" stroke="#000" stroke-width="2" marker-end="url(#d8-m)"/>
<svg x="170" y="70" width="20" height="20" viewBox="0 0 20 20"><circle cx="20" cy="10" r="10" fill="#008800"/></svg>
<g clip-path="url(#d8-box)"><rect x="10" y="85" width="40" height="10" fill="#880000"/><rect x="190" y="85" width="5" height="10" fill="#000088"/></g>
<line x1="5" y1="NaN" x2="5" y2="NaN" stroke="#000"/>
</svg>`;

test(
  "class B, task 18 group 8d: clips, fill rule, paint order, joins -- what the check read without",
  { timeout: TIMEOUT },
  async () => {
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    type Clip = { parts: { polygons: number[][][]; evenOdd: boolean }[] };
    type Shape = {
      what: string;
      lines: { points: number[][]; closed: boolean }[];
      dashed: { points: number[][]; closed: boolean }[];
      e: number[];
      fill: number[] | null;
      stroke: number[] | null;
      strokeWidth: number;
      fillAlpha: number;
      strokeAlpha: number;
      cap: string;
      clips: Clip[];
      evenOdd: boolean;
      join: string;
      miter: number;
      strokeFirst: boolean;
    };
    // 1. The reader: each shape's clips in the drawing's coordinates (the viewport, then its own),
    //    a shape whose box misses its clip left out (Chrome leaves it out), the new properties.
    const read = svgs.readSvg(PROBE_8D) as {
      shapes: Shape[];
      unread: string[];
      viewport: number[];
    };
    assert.deepEqual(read.unread, []);
    assert.deepEqual(read.viewport, [0, 0, 200, 100], "the viewport, back through the viewBox");
    assert.deepEqual(
      read.shapes.map((s) => s.what),
      [
        "rect",
        "rect",
        "path",
        "rect",
        "polyline",
        "polyline",
        "line",
        "circle",
        "circle",
        "rect",
        "line",
      ],
      "the rect outside its bounding-box clip is not drawn",
    );
    const rgb = (c: number[] | null) => (c ?? []).map((v) => Math.round(v * 255));
    const [clipped, css, star, ordered, joined, mitred, , marker, nested] = read.shapes;
    assert.equal(clipped.clips.length, 2, "the viewport, and its clip path");
    assert.deepEqual(rgb(css.fill), [0x2f, 0x4f, 0x4f], "a colour by name the reader did not know");
    // the CSS circle on the STROKE box: centre (78 + 15, 8 + 10), radius 8
    const ring = css.clips[1].parts[0].polygons[0];
    const xs = ring.map((p) => p[0]);
    assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - 93) < 0.01, JSON.stringify(xs));
    assert.ok(star.evenOdd && Math.abs(star.fillAlpha - 0.5) < 1e-9, "even-odd, and rgba's alpha");
    assert.deepEqual(rgb(ordered.fill), [0, 0x80, 0], "hsl()");
    assert.ok(ordered.strokeFirst, "paint-order: stroke");
    assert.deepEqual([joined.join, joined.cap, mitred.miter], ["round", "square", 1.5]);
    assert.equal(marker.clips.length, 2, "a marker clipped to its box");
    assert.equal(nested.clips.length, 2, "a nested drawing clipped to its viewport");

    // 2. The matcher, against paths drawn as Chrome draws them (measured 2026-11-09): every clip
    //    in page space, after the page's own and with a clip path's box before it; even-odd as
    //    `f*`; cap, join, miter in the graphics state; the stroke first when the source says so.
    const base = [2.25, 0, 0, -2.25, 150, 700];
    const page = (p: number[]) => [
      base[0] * p[0] + base[2] * p[1] + base[4],
      base[1] * p[0] + base[3] * p[1] + base[5],
    ];
    const rect = (b: number[]) => [
      [b[0], b[1]],
      [b[2], b[1]],
      [b[2], b[3]],
      [b[0], b[3]],
    ];
    const CAP: Record<string, number> = { butt: 0, round: 1, square: 2 };
    const JOIN: Record<string, number> = { miter: 0, round: 1, bevel: 2 };
    type Plain = Record<string, unknown>;
    const build = () => {
      const vectors: Plain[] = [];
      let order = 0;
      for (const s of read.shapes) {
        const clips = [{ polygons: [rect([0, 0, 2000, 2000])], evenOdd: false }];
        for (const c of s.clips) {
          const polygons = c.parts[0].polygons.map((p) => p.map(page));
          const xs = polygons.flat().map((p) => p[0]);
          const ys = polygons.flat().map((p) => p[1]);
          clips.push(
            {
              polygons: [
                rect([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]),
              ],
              evenOdd: false,
            },
            { polygons, evenOdd: c.parts[0].evenOdd },
          );
        }
        const m = svgs.mul(s.e, base);
        const length = s.dashed.reduce(
          (n, l) =>
            n +
            l.points.reduce(
              (t, p, k, a) => (k ? t + Math.hypot(p[0] - a[k - 1][0], p[1] - a[k - 1][1]) : 0),
              0,
            ),
          0,
        );
        const common = { page: 1, m, clips, cap: CAP[s.cap], join: JOIN[s.join], miter: s.miter };
        const fill = s.fill && {
          ...common,
          fill: s.fill,
          stroke: null,
          fillAlpha: s.fillAlpha,
          strokeAlpha: 1,
          lineWidth: 1,
          lines: s.lines,
          evenOdd: s.evenOdd,
        };
        const stroke = s.stroke &&
          length > 0 && {
            ...common,
            fill: null,
            stroke: s.stroke,
            fillAlpha: 1,
            strokeAlpha: s.strokeAlpha,
            lineWidth: s.strokeWidth,
            lines: s.dashed,
            evenOdd: false,
          };
        for (const v of s.strokeFirst ? [stroke, fill] : [fill, stroke]) {
          if (v) vectors.push({ ...v, order: order++ });
        }
      }
      return vectors;
    };
    const check = (edit: (v: Plain[]) => void = () => {}) => {
      const vectors = build();
      edit(vectors);
      return svgs.compareSvg(read, vectors, [], new Set()).problems as string[];
    };
    assert.deepEqual(check(), [], "the drawing as Chrome draws it");
    // A NaN line's sliver (a hairline 0.12 long where the source's line draws nothing, as at x 497
    // in the zip set, measured) is that line, not an added path -- too long for the size rule.
    assert.deepEqual(
      check((v) =>
        v.push({
          ...v[v.length - 1],
          order: v.length + 1,
          fill: null,
          stroke: [0, 0, 0],
          lineWidth: 0,
          lines: [
            {
              points: [
                [5, 0],
                [5.12, 0],
              ],
              closed: false,
            },
          ],
          m: base,
        }),
      ),
      [],
      "a NaN line's sliver",
    );
    // 3. ...and each of them drawn otherwise FAILS, by name.
    const of = (v: Plain[], what: (x: Plain) => boolean) => v.find(what) as Plain;
    const isFill = (rgbHex: number[]) => (x: Plain) =>
      Array.isArray(x.fill) && rgb(x.fill as number[]).join() === rgbHex.join();
    const dropLastClip = (x: Plain) => {
      x.clips = (x.clips as unknown[]).slice(0, -2);
    };
    const fails = (what: string, edit: (v: Plain[]) => void, pattern: RegExp) => {
      const problems = check(edit);
      assert.ok(
        problems.some((p) => pattern.test(p)),
        `${what} passed: ${JSON.stringify(problems)}`,
      );
    };
    fails(
      "a clip path lost",
      (v) => dropLastClip(of(v, isFill([0, 0x88, 0]))),
      /fill clipped differently/,
    );
    fails(
      "a clip path smaller",
      (v) => {
        const x = of(v, isFill([0, 0x88, 0]));
        const clips = x.clips as { polygons: number[][][] }[];
        const c = clips[clips.length - 1];
        // shrink the circle towards its centre
        const ps = c.polygons[0];
        const cx = ps.reduce((s, p) => s + p[0], 0) / ps.length;
        const cy = ps.reduce((s, p) => s + p[1], 0) / ps.length;
        clips[clips.length - 1] = {
          ...c,
          polygons: [ps.map(([px, py]) => [cx + (px - cx) * 0.6, cy + (py - cy) * 0.6])],
        };
      },
      /fill clipped differently: \([\d.]+, [\d.]+\) shown in its source, cut in the PDF/,
    );
    fails(
      "a marker unclipped",
      (v) => dropLastClip(of(v, isFill([0xaa, 0, 0]))),
      /clipped differently/,
    );
    fails(
      "a nested drawing unclipped",
      (v) => dropLastClip(v.filter(isFill([0, 0x88, 0]))[1] as Plain),
      /clipped differently/,
    );
    fails(
      "the fill rule",
      (v) => (of(v, (x) => x.evenOdd === true).evenOdd = false),
      /filled non-zero, even-odd in its source/,
    );
    fails(
      "the paint order",
      (v) => {
        const f = of(v, isFill([0, 0x80, 0]));
        const s = v.find((x) => x.order === (f.order as number) - 1) as Plain;
        [f.order, s.order] = [s.order, f.order];
      },
      /fill painted first, its stroke first in its source/,
    );
    fails(
      "the join",
      (v) => (of(v, (x) => x.join === 1).join = 0),
      /joined miter, round in its source/,
    );
    fails(
      "the cap",
      (v) => (of(v, (x) => x.cap === 2).cap = 0),
      /capped butt, square in its source/,
    );
    fails(
      "the miter limit",
      (v) => (of(v, (x) => x.miter === 1.5).miter = 4),
      /miter limit 4, 1\.5 in its source/,
    );
    fails(
      "a path added after the last (a hidden shape drawn)",
      (v) =>
        v.push({
          ...(v[0] as Plain),
          order: v.length + 5,
          fill: [0, 0, 0.5],
          lines: [
            {
              points: [
                [150, 5],
                [190, 5],
                [190, 9],
                [150, 9],
              ],
              closed: true,
            },
          ],
          m: base,
        }),
      /path\(s\) drawn among its shapes that its source does not have/,
    );

    // 4. End to end: Chrome draws every one of them as the source does, and the build PASSES.
    const dir = join(work, "task18-8d");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_8D}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
  },
);

// Group 8e: gradients with stop-opacity -- uniform, radial with an rgba() stop, a rotated stroke
// gradient in percent, and fill-opacity on top.
const PROBE_8E = `<svg viewBox="0 0 200 100" width="400" height="200" xmlns="http://www.w3.org/2000/svg">
<defs><linearGradient id="e8-u"><stop offset="0" stop-color="#ff0000" stop-opacity="0.5"/><stop offset="1" stop-color="#0000ff" stop-opacity="0.5"/></linearGradient>
<radialGradient id="e8-r"><stop offset="0" stop-color="#ffffff" stop-opacity="0.2"/><stop offset="1" stop-color="rgba(0,128,0,0.7)"/></radialGradient>
<linearGradient id="e8-s" x1="0" y1="0" x2="0" y2="1" gradientTransform="rotate(20)"><stop offset="0.1" stop-color="#000000"/><stop offset="0.9" stop-color="#cc6600" stop-opacity="30%"/></linearGradient></defs>
<rect x="10" y="10" width="60" height="40" fill="url(#e8-u)"/>
<circle cx="110" cy="30" r="20" fill="url(#e8-r)"/>
<rect x="150" y="10" width="40" height="40" fill="none" stroke="url(#e8-s)" stroke-width="6"/>
<rect x="10" y="60" width="80" height="30" fill="url(#e8-s)" fill-opacity="0.5"/>
</svg>`;

test(
  "class B, task 18 group 8e: a gradient with stop-opacity, colour and alpha",
  { timeout: TIMEOUT },
  async () => {
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    // 1. The reader keeps each stop's opacity (stop-opacity, a percentage, a colour's own alpha).
    const read = svgs.readSvg(PROBE_8E);
    assert.deepEqual(read.unread, []);
    const opacities = (k: number) =>
      (read.shapes[k].fillGradient ?? read.shapes[k].strokeGradient).stops.map(
        (s: { opacity: number }) => +s.opacity.toFixed(3),
      );
    assert.deepEqual(
      [opacities(0), opacities(1), opacities(2)],
      [
        [0.5, 0.5],
        [0.2, 0.7],
        [1, 0.3],
      ],
    );
    // 2. The matcher, against Chrome's writing (measured 2026-11-09): the colour as one shading,
    //    the alpha as a grey one (a luminosity soft mask), both under the pattern's matrix.
    const base = [2.25, 0, 0, -2.25, 150, 700];
    const hex2 = (v: number) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0");
    type G = {
      kind: string;
      geometry: number[];
      transform: number[];
      units: string;
      stops: { offset: number; colour: number[]; opacity: number }[];
    };
    type Plain = Record<string, unknown>;
    const shadingFor = (g: G, lines: { points: number[][] }[], m: number[], alpha: boolean) => {
      const xs = lines.flatMap((l) => l.points.map((p) => p[0]));
      const ys = lines.flatMap((l) => l.points.map((p) => p[1]));
      const [bx, by] = [Math.min(...xs), Math.min(...ys)];
      const box =
        g.units === "userSpaceOnUse"
          ? [1, 0, 0, 1, 0, 0]
          : [Math.max(...xs) - bx, 0, 0, Math.max(...ys) - by, bx, by];
      const stops = g.stops.map((s) => [
        s.offset,
        alpha ? `#${hex2(s.opacity).repeat(3)}` : `#${s.colour.map(hex2).join("")}`,
      ]);
      const [a, b, c, d, e] = g.geometry;
      const ir =
        g.kind === "linear"
          ? ["RadialAxial", "axial", null, stops, [a, b], [c, d], null, null]
          : ["RadialAxial", "radial", null, stops, [d, e], [a, b], 0, c];
      return { ir, matrix: svgs.mul(svgs.mul(g.transform, box), m) };
    };
    const build = () =>
      read.shapes.map((s: Plain & { lines: { points: number[][] }[]; e: number[] }, k: number) => {
        const m = svgs.mul(s.e, base);
        const g = (s.fillGradient ?? s.strokeGradient) as G;
        const as = s.fillGradient ? "fill" : "stroke";
        return {
          page: 1,
          order: k,
          fill: null,
          stroke: null,
          fillAlpha: s.fillAlpha,
          strokeAlpha: s.strokeAlpha,
          lineWidth: s.strokeWidth,
          lines: as === "fill" ? s.lines : s.dashed,
          m,
          [`${as}Shading`]: shadingFor(g, s.lines, m, false),
          [`${as}AlphaShading`]: shadingFor(g, s.lines, m, true),
        };
      });
    const check = (edit: (v: Plain[]) => void = () => {}) => {
      const vectors = build();
      edit(vectors);
      return svgs.compareSvg(read, vectors, [], new Set()).problems as string[];
    };
    assert.deepEqual(check(), [], "colour and alpha as Chrome writes them");
    const fails = (what: string, edit: (v: Plain[]) => void, pattern: RegExp) => {
      const problems = check(edit);
      assert.ok(
        problems.some((p) => pattern.test(p)),
        `${what} passed: ${JSON.stringify(problems)}`,
      );
    };
    fails(
      "its opacity lost",
      (v) => delete v[0].fillAlphaShading,
      /drawn without its gradient's stop opacity/,
    );
    fails(
      "its opacity changed",
      (v) => {
        const s = v[1].fillAlphaShading as { ir: unknown[]; matrix: number[] };
        v[1].fillAlphaShading = {
          ...s,
          ir: [
            ...s.ir.slice(0, 3),
            [
              [0, "#ffffff"],
              [1, "#ffffff"],
            ],
            ...s.ir.slice(4),
          ],
        };
      },
      /gradient opacity 1\.00 at/,
    );
    // 3. End to end: Chrome draws them, and the build PASSES.
    const dir = join(work, "task18-8e");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_8E}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
  },
);

// Group 8f: a drawing's own <image> -- a 4x2 PNG fitted (meet), sliced on whole pixels (xMin, and
// x-mid where the slice falls mid-pixel), stretched, turned and faded.
const PNG_4X2 =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAIUlEQVR4nAXBMQEAAAzCsGrqPWEIQwSylgAeBoswb2Z2PkeCB4FdgMvyAAAAAElFTkSuQmCC";
const PROBE_8F = `<svg viewBox="0 0 200 100" width="400" height="200" xmlns="http://www.w3.org/2000/svg">
<image x="10" y="10" width="40" height="40" href="data:image/png;base64,${PNG_4X2}"/>
<image x="60" y="10" width="40" height="40" preserveAspectRatio="xMinYMax slice" href="data:image/png;base64,${PNG_4X2}"/>
<image x="110" y="10" width="30" height="40" preserveAspectRatio="xMidYMid slice" href="data:image/png;base64,${PNG_4X2}"/>
<image x="150" y="10" width="40" height="40" preserveAspectRatio="none" href="data:image/png;base64,${PNG_4X2}"/>
<image x="10" y="60" width="40" height="20" transform="rotate(10 30 70)" opacity="0.5" href="data:image/png;base64,${PNG_4X2}"/>
</svg>`;

test(
  "class B, task 18 group 8f: an <image> in a drawing, placed and pixel for pixel",
  { timeout: TIMEOUT },
  async () => {
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    // 1. Counted as image paints (Chrome paints each as an image), and read with its placing.
    assert.equal(core.extractSourceTokens([`<body>${PROBE_8F}</body>`]).expectedImages, 5);
    const read = svgs.readSvg(PROBE_8F);
    assert.deepEqual(read.unread, []);
    assert.equal(read.images.length, 5);
    // The crops Chrome writes (measured 2026-11-09): the whole image; under slice only the whole
    // pixels the viewport shows -- 0..2 for xMin, 1..3 where x-mid falls at 1.25..2.75.
    const crops = read.images.map((img: unknown) => svgs.imagePlacement(img, 4, 2).crop);
    assert.deepEqual(crops, [
      [0, 0, 4, 2],
      [0, 0, 2, 2],
      [1, 0, 2, 2],
      [0, 0, 4, 2],
      [0, 0, 4, 2],
    ]);
    const corner = (k: number, u: number, v: number) => {
      const m = svgs.imagePlacement(read.images[k], 4, 2).unit;
      return [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]].map(
        (x: number) => +x.toFixed(6),
      );
    };
    assert.deepEqual(
      [corner(0, 0, 1), corner(0, 1, 0)],
      [
        [10, 20],
        [50, 40],
      ],
      "meet: fitted, centred",
    );
    // x-mid slice into 30 wide at x 110: the image scaled to 80 wide starts at 85, so its pixels
    // 1..3 land at 105..145, then the viewport (110..140) clips them
    assert.deepEqual(
      [corner(2, 0, 1), corner(2, 1, 0)],
      [
        [105, 10],
        [145, 50],
      ],
      "slice: its pixels where they fall",
    );

    // 2. The matcher, against paints placed as Chrome places them, under one base.
    const base = [2.25, 0, 0, -2.25, 150, 700];
    type Plain = Record<string, unknown>;
    const build = (): Plain[] =>
      read.images.map((img: { alpha: number }, k: number) => {
        const p = svgs.imagePlacement(img, 4, 2);
        return {
          page: 1,
          order: k,
          m: svgs.mul(p.unit, base),
          width: p.crop[2],
          height: p.crop[3],
          alpha: img.alpha,
          clips: [],
        };
      });
    const check = (edit: (v: Plain[]) => void = () => {}) => {
      const paints = build();
      edit(paints);
      return svgs.compareSvg(read, [], [], new Set(), paints, () => [4, 2]) as {
        problems: string[];
        images: { crop: number[] }[];
      };
    };
    // The slice viewports clip their images: the paints of 1 and 2 carry that clip, as Chrome's do.
    const withClips = (v: Plain[]) => {
      for (const k of [1, 2]) {
        const [x, y, w, h] = read.images[k].box;
        const at = (px: number, py: number) => [base[0] * px + base[4], base[3] * py + base[5]];
        v[k].clips = [
          { polygons: [[at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h)]], evenOdd: false },
        ];
      }
    };
    const good = check(withClips);
    assert.deepEqual(good.problems, [], "the images as Chrome paints them");
    assert.equal(good.images.length, 5, "each matched, its crop for the pixel check");
    const fails = (what: string, edit: (v: Plain[]) => void, pattern: RegExp) => {
      const { problems } = check((v) => {
        withClips(v);
        edit(v);
      });
      assert.ok(
        problems.some((p) => pattern.test(p)),
        `${what} passed: ${JSON.stringify(problems)}`,
      );
    };
    fails(
      "moved",
      (v) => (v[0].m = svgs.mul([1, 0, 0, 1, 3, 0], v[0].m as number[])),
      /an <image> at \(10, 10\) not painted where its source puts it/,
    );
    // Flipped and stretched about its own first corner, which stays put: the other two catch it.
    fails(
      "flipped",
      (v) => (v[3].m = svgs.mul([1, 0, 0, -1, 0, 0], v[3].m as number[])),
      /an <image> at \(150, 10\) not painted where/,
    );
    fails(
      "stretched",
      (v) => (v[3].m = svgs.mul([1.5, 0, 0, 1, 0, 0], v[3].m as number[])),
      /an <image> at \(150, 10\) not painted where/,
    );
    fails(
      "the whole image for a slice",
      (v) => (v[1].width = 4),
      /painted 4x2, its source's 2x2 pixels/,
    );
    fails("its opacity", (v) => (v[4].alpha = 1), /at opacity 1\.00, 0\.50 in its source/);
    fails("unclipped", (v) => (v[2].clips = []), /clipped differently/);
    fails(
      "an image added",
      (v) => v.push({ ...v[0], order: 9, m: svgs.mul([20, 0, 0, -20, 160, 90], base) }),
      /drawn among its shapes that its source does not have \(first: an image/,
    );

    // 3. End to end: Chrome paints them, the build PASSES, all five pixel for pixel. The drawing
    //    comes FIRST in the body, so its images are painted before the report's own <img>: that
    //    one must still pair with its own paint, not with a drawing's.
    const dir = join(work, "task18-8f");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    const first = sample.replace(/<body\b[^>]*>/i, (tag) => `${tag}${PROBE_8F}`);
    assert.notEqual(first, sample);
    writeFileSync(join(dir, "member_0_report.html"), first);
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    has(r.out, /images: {3}6 of 6 identical to their sources, pixel for pixel/);
  },
);

// Group 8g: <pattern> paints -- turned, through a viewBox, in bounding-box content units, on a
// stroke.
const PROBE_8G = `<svg viewBox="0 0 200 100" width="400" height="200" xmlns="http://www.w3.org/2000/svg">
<defs><pattern id="g8-t" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><rect width="5" height="5" fill="#cc0000"/></pattern>
<pattern id="g8-v" width="0.25" height="0.5" viewBox="0 0 20 10"><circle cx="10" cy="5" r="4" fill="#0000cc" stroke="#00aa00" stroke-width="2"/></pattern>
<pattern id="g8-b" width="0.5" height="0.5" patternContentUnits="objectBoundingBox"><rect width="0.25" height="0.25" fill="#008800"/></pattern></defs>
<rect x="10" y="10" width="60" height="40" fill="url(#g8-t)"/>
<rect x="80" y="10" width="80" height="40" fill="url(#g8-v)"/>
<circle cx="40" cy="75" r="20" fill="url(#g8-b)"/>
<rect x="100" y="60" width="90" height="35" fill="none" stroke="url(#g8-t)" stroke-width="6"/>
</svg>`;

test(
  "class B, task 18 group 8g: a <pattern>, pixel by pixel against its own content",
  { timeout: TIMEOUT },
  async () => {
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    const read = svgs.readSvg(PROBE_8G);
    assert.deepEqual(read.unread, []);
    const [turned, viewed, units, stroked] = read.shapes;
    assert.ok(
      turned.fillPattern && viewed.fillPattern && units.fillPattern && stroked.strokePattern,
    );
    // 1. The pattern's own colour at a point: its tile, units, transform, viewBox, content.
    const at = (
      s: { fillPattern?: unknown; strokePattern?: unknown; lines: { points: number[][] }[] },
      x: number,
      y: number,
    ) => {
      const xs = s.lines.flatMap((l) => l.points.map((p) => p[0]));
      const ys = s.lines.flatMap((l) => l.points.map((p) => p[1]));
      const c = svgs.patternColour(
        s.fillPattern ?? s.strokePattern,
        x,
        y,
        [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
        0.2,
      );
      return c === null ? null : c.map((v: number) => Math.round(v * 255));
    };
    // turned 30 degrees: (2.5, 2.5) of the pattern's space, turned onto the shape, is red
    const r = (Math.PI / 6) as number;
    const [px, py] = [2.5 * Math.cos(r) - 2.5 * Math.sin(r), 2.5 * Math.sin(r) + 2.5 * Math.cos(r)];
    assert.deepEqual(at(turned, px, py), [0xcc, 0, 0, 255], "inside the turned square");
    // (4.5, 0.5) is inside the square unturned; turned back 30 degrees it is (4.1, 8.2) of the tile
    assert.deepEqual(at(turned, 4.5, 0.5), [0, 0, 0, 0], "a spot only the unturned square holds");
    // viewBox 20x10 into a 20x20 tile (a quarter of 80 by half of 40), meet: the circle centred
    assert.deepEqual(at(viewed, 90, 20), [0, 0, 0xcc, 255], "the circle's middle");
    assert.deepEqual(at(viewed, 90 + 4.5, 20), [0, 0xaa, 0, 255], "on its stroke");
    assert.equal(at(viewed, 90 + 4, 20), null, "on the stroke's edge: skipped");
    // objectBoundingBox content: a quarter of the circle's 40 box, from the tile's corner
    assert.deepEqual(at(units, 20 + 5, 55 + 5), [0, 0x88, 0, 255]);
    assert.deepEqual(at(units, 20 + 15, 55 + 5), [0, 0, 0, 0]);
    assert.equal(at(units, 20 + 10, 55 + 5), null, "the content's edge: skipped");

    // 2. Against a raster: one made from the source matches; a recoloured or shifted one does not.
    const base = [1.1, 0, 0, -1.1, 30, 600];
    const W = 223;
    const H = 112;
    // Chrome's: the whole viewport (200 by 100 units, 220 by 110 on the page), row 0 at the top --
    // v = 1 is the drawing's y 0 (page y 600), v = 0 its y 100 (page y 490)
    const unit = [220, 0, 0, 110, 30, 490];
    const makeRaster = (s: Record<string, unknown>, kind: string, shift = 0, recolour = false) => {
      const m = svgs.mul(s.e as number[], base);
      const toShape = svgs.mul(unit, [1 / m[0], 0, 0, 1 / m[3], -m[4] / m[0], -m[5] / m[3]]);
      const data = new Uint8Array(W * H * 4);
      const lines = s.lines as { points: number[][] }[];
      const xs = lines.flatMap((l) => l.points.map((p) => p[0]));
      const ys = lines.flatMap((l) => l.points.map((p) => p[1]));
      const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      for (let j = 0; j < H; j++)
        for (let i = 0; i < W; i++) {
          const u = (i + 0.5) / W;
          const v = 1 - (j + 0.5) / H;
          const x = toShape[0] * u + toShape[2] * v + toShape[4] + shift;
          const y = toShape[1] * u + toShape[3] * v + toShape[5];
          const c = svgs.patternColour(
            kind === "fill" ? s.fillPattern : s.strokePattern,
            x,
            y,
            box,
            0,
          ) ?? [1, 1, 1, 0];
          // 12 levels: past the 8 a solid pixel is allowed, inside the 16 an edge pixel is
          const rgb = recolour ? [c[0], Math.min(1, c[1] + 12 / 255), c[2]] : c;
          data.set(
            [...rgb.slice(0, 3).map((t: number) => Math.round(t * 255)), Math.round(c[3] * 255)],
            4 * (j * W + i),
          );
        }
      return { m: unit, pixels: { width: W, height: H, data } };
    };
    const differs = (s: Record<string, unknown>, kind: string, raster: unknown) =>
      svgs.rasterDifference(
        kind === "fill" ? s.fillPattern : s.strokePattern,
        raster,
        s,
        kind,
        svgs.mul(s.e as number[], base),
      );
    for (const [s, kind] of [
      [turned, "fill"],
      [viewed, "fill"],
      [units, "fill"],
      [stroked, "stroke"],
    ] as const) {
      assert.equal(differs(s, kind, makeRaster(s, kind)), null, `${kind} as its source`);
      const label = `${s.what} ${kind}`;
      assert.match(
        String(differs(s, kind, makeRaster(s, kind, 0, true))),
        /pattern: \d+ of \d+ pixels differ/,
        `${label} recoloured`,
      );
      assert.match(
        String(differs(s, kind, makeRaster(s, kind, 1.5))),
        /pattern: \d+ of \d+ pixels differ/,
        `${label} shifted`,
      );
    }

    // 3. End to end: Chrome rasterises them, and the build PASSES.
    const dir = join(work, "task18-8g");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_8G}</body>`),
    );
    const built = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(built.code, 0, tail(built.out));
  },
);

// Group 8h: masks -- luminance with grey and half-opaque white, alpha, in bounding-box content
// units, and over a group of two shapes.
const PROBE_8H = `<svg viewBox="0 0 200 100" width="400" height="200" xmlns="http://www.w3.org/2000/svg">
<defs><mask id="h8-l"><rect x="0" y="0" width="40" height="50" fill="#ffffff"/><rect x="40" y="0" width="60" height="25" fill="#808080"/><rect x="40" y="25" width="60" height="25" fill="#ffffff" fill-opacity="0.5"/></mask>
<mask id="h8-a" style="mask-type: alpha"><rect x="100" y="0" width="50" height="50" fill="#ff0000" fill-opacity="0.25"/></mask>
<mask id="h8-b" maskContentUnits="objectBoundingBox"><rect x="0" y="0" width="0.5" height="1" fill="#ffffff"/></mask></defs>
<rect x="5" y="5" width="90" height="40" fill="#008800" mask="url(#h8-l)"/>
<rect x="105" y="5" width="40" height="40" fill="#000088" mask="url(#h8-a)"/>
<rect x="155" y="5" width="40" height="40" fill="#880000" mask="url(#h8-b)"/>
<g mask="url(#h8-l)"><rect x="10" y="60" width="20" height="30" fill="#884400"/><circle cx="60" cy="75" r="12" fill="#004488"/></g>
</svg>`;

test(
  "class B, task 18 group 8h: a mask, its value where the shape is",
  { timeout: TIMEOUT },
  async () => {
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    const read = svgs.readSvg(PROBE_8H);
    assert.deepEqual(read.unread, []);
    assert.equal(read.shapes.length, 5);
    assert.ok(
      read.shapes.every((s: { mask?: unknown }) => s.mask),
      "each shape under its mask, a group's too",
    );
    // 1. The source mask's value: luminance times alpha (sRGB, as Chrome: #808080 is 0.50),
    //    alpha for an alpha mask, 0 outside its content and region; null on an edge.
    const at = (k: number, x: number, y: number) => {
      const v = svgs.svgMaskValue(read.shapes[k].mask, x, y, 0.3);
      return v === null ? null : +v.toFixed(3);
    };
    assert.equal(at(0, 20, 20), 1, "white");
    assert.equal(at(0, 60, 10), 0.502, "#808080");
    assert.equal(at(0, 60, 35), 0.5, "white at half opacity");
    assert.equal(at(1, 120, 20), 0.25, "an alpha mask: red's alpha, not its luminance");
    assert.equal(at(2, 165, 20), 1, "the box's left half");
    assert.equal(at(2, 185, 20), 0, "its right half");
    assert.equal(at(0, 40, 10), null, "a content edge");
    // 2. The PDF's soft mask: its group composited, its transfer applied (Chrome's first pass is
    //    a black page under an inverting transfer: nothing).
    const page = [
      [
        [0, 0],
        [100, 0],
        [100, 100],
        [0, 100],
      ],
    ];
    const nothing = {
      subtype: "Alpha",
      transfer: Array.from({ length: 256 }, (_, k) => 255 - k),
      items: [{ kind: "fill", polygons: page, evenOdd: false, colour: [0, 0, 0], alpha: 1 }],
    };
    assert.equal(svgs.pdfMaskValue(nothing, 50, 50), 0);
    const quarter = {
      subtype: "Alpha",
      items: [{ kind: "fill", polygons: page, evenOdd: false, colour: [1, 0, 0], alpha: 0.25 }],
    };
    assert.equal(svgs.pdfMaskValue(quarter, 50, 50), 0.25);
    // 3. The matcher: each shape's paint under a mask made from its source mask (as Chrome's
    //    image of it), one pixel a unit; right passes, a lighter or a missing mask fails.
    const base = [1, 0, 0, -1, 0, 100];
    type Plain = Record<string, unknown>;
    const maskImage = (mk: unknown, change = 0) => {
      const [W, H] = [200, 100];
      const data = new Uint8Array(W * H * 4);
      for (let j = 0; j < H; j++)
        for (let i = 0; i < W; i++) {
          const v = svgs.svgMaskValue(mk, i + 0.5, j + 0.5, 0) ?? 0;
          data[4 * (j * W + i) + 3] = Math.round(Math.min(1, v + change) * 255);
        }
      // the unit square onto the drawing's 200 by 100 (row 0 at the top), through the base
      return {
        subtype: "Alpha",
        items: [
          { kind: "image", m: [200, 0, 0, 100, 0, 0], pixels: { width: W, height: H, data } },
        ],
      };
    };
    const build = (edit?: (s: Plain, v: Plain) => void) =>
      read.shapes.map((s: Plain & { e: number[] }, k: number) => {
        const v: Plain = {
          page: 1,
          order: k,
          fill: s.fill,
          stroke: null,
          fillAlpha: s.fillAlpha,
          strokeAlpha: 1,
          lineWidth: 1,
          lines: s.lines,
          m: svgs.mul(s.e, base),
          mask: maskImage(s.mask),
        };
        edit?.(s, v);
        return v;
      });
    const problems = (edit?: (s: Plain, v: Plain) => void) =>
      svgs.compareSvg(read, build(edit), [], new Set()).problems as string[];
    assert.deepEqual(problems(), [], "the masks as Chrome writes them");
    const fails = (what: string, edit: (s: Plain, v: Plain) => void, pattern: RegExp) => {
      const p = problems(edit);
      assert.ok(
        p.some((x) => pattern.test(x)),
        `${what} passed: ${JSON.stringify(p)}`,
      );
    };
    fails(
      "a lighter mask",
      (s, v) => {
        if (s === read.shapes[0]) v.mask = maskImage(s.mask, 0.2);
      },
      /masked 0\.\d+ at .*, 0\.\d+ in its source/,
    );
    fails(
      "no mask",
      (s, v) => {
        if (s === read.shapes[1]) delete v.mask;
      },
      /masked 1\.00 at .*, 0\.25 in its source/,
    );
    fails(
      "a group's mask lost",
      (s, v) => {
        if (s === read.shapes[4]) delete v.mask;
      },
      /a <circle>'s fill masked 1\.00/,
    );

    // 4. End to end: Chrome draws them (each twice, once under nothing), and the build PASSES.
    const dir = join(work, "task18-8h");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_8H}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
  },
);

// Group 8i: filters, one primitive (or chain) an element, laid out apart.
const PROBE_8I = `<svg viewBox="0 0 300 150" width="600" height="300" xmlns="http://www.w3.org/2000/svg">
<defs>
<filter id="i8-blur"><feGaussianBlur stdDeviation="2"/></filter>
<filter id="i8-off"><feOffset dx="3" dy="2"/></filter>
<filter id="i8-flood"><feFlood flood-color="#cc0000" flood-opacity="0.5"/></filter>
<filter id="i8-sat"><feColorMatrix type="saturate" values="0.3"/></filter>
<filter id="i8-tr"><feComponentTransfer><feFuncG type="linear" slope="0.5" intercept="0.2"/></feComponentTransfer></filter>
<filter id="i8-drop" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="3" dy="3" stdDeviation="1" flood-color="#000000" flood-opacity="0.5"/></filter>
<filter id="i8-dil"><feMorphology operator="dilate" radius="1.5"/></filter>
<filter id="i8-in"><feFlood flood-color="#0000cc" result="f"/><feComposite in="f" in2="SourceAlpha" operator="in"/></filter>
<filter id="i8-merge" width="150%"><feOffset dx="6" dy="0" result="o"/><feMerge><feMergeNode in="o"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
</defs>
<rect x="20" y="15" width="50" height="25" fill="#cc6600" filter="url(#i8-blur)"/>
<rect x="120" y="15" width="50" height="25" fill="#cc6600" opacity="0.6" filter="url(#i8-off)"/>
<rect x="220" y="15" width="50" height="25" fill="#cc6600" filter="url(#i8-flood)"/>
<rect x="20" y="62" width="50" height="25" fill="#cc6600" filter="url(#i8-sat)"/>
<rect x="120" y="62" width="50" height="25" fill="#cc6600" filter="url(#i8-tr)"/>
<circle cx="245" cy="72" r="12" fill="#cc6600" filter="url(#i8-drop)"/>
<rect x="20" y="110" width="50" height="25" fill="#cc6600" filter="url(#i8-dil)"/>
<rect x="120" y="110" width="50" height="25" fill="#cc6600" filter="url(#i8-in)"/>
<rect x="210" y="110" width="40" height="25" fill="#cc6600" filter="url(#i8-merge)"/>
<rect x="285" y="5" width="10" height="10" fill="#333333"/>
</svg>`;

test(
  "class B, task 18 group 8i: a filter, its image against the source run through it",
  { timeout: TIMEOUT },
  async () => {
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    const fx = await import(pathToFileURL(join(ROOT, "src", "report_filter.ts")).href);
    // 1. The reader: each filtered element is a filter use, its content not a shape of its own.
    const read = svgs.readSvg(PROBE_8I);
    assert.deepEqual(read.unread, []);
    assert.equal(read.shapes.length, 1, "only the unfiltered square, which places the drawing");
    assert.equal(read.filters.length, 9);
    assert.ok(
      read.filters.every((f: { linear: boolean }) => f.linear),
      "linearRGB by default",
    );
    assert.deepEqual(
      read.filters[0].region.map((v: number) => +v.toFixed(2)),
      [15, 12.5, 75, 42.5],
      "the box widened by a tenth",
    );
    // 2. The primitives: a blur keeps the alpha it spreads, an offset moves, a flood fills its region,
    //    a linear transfer runs in linear light (Chrome's green 136 at slope 0.5, intercept 0.2 is
    //    154, measured).
    const one = fx.blank(21, 21);
    one.data.set([1, 1, 1, 1], 4 * (10 * 21 + 10));
    const spread = fx.blur(one, 2, 2);
    let total = 0;
    for (let k = 0; k < 21 * 21; k++) total += spread.data[4 * k + 3];
    assert.ok(Math.abs(total - 1) < 1e-9, `a blur conserves: ${total}`);
    assert.equal(fx.offset(one, 2, 1).data[4 * (11 * 21 + 12) + 3], 1);
    assert.equal(fx.flood(4, 4, [1, 0, 0, 0.5], [1, 1, 3, 3]).data[4 * (2 * 4 + 2) + 3], 0.5);
    assert.equal(fx.flood(4, 4, [1, 0, 0, 0.5], [1, 1, 3, 3]).data[3], 0);
    const g = fx.blank(1, 1);
    g.data.set([0, 136 / 255, 0, 1]);
    const out = fx.runFilter(
      {
        primitives: [
          {
            tag: "fecomponenttransfer",
            attrs: {},
            funcs: { fefuncg: { type: "linear", slope: "0.5", intercept: "0.2" } },
          },
        ],
        linear: true,
        unit: [1, 1],
        region: [0, 0, 1, 1],
      },
      g,
    );
    assert.equal(Math.round(out.data[1] * 255), 154);
    // 3. The comparison: an image built from the source's own run matches; the same pixels against
    //    a different deviation, or at another opacity, do not.
    const base = [2, 0, 0, -2, 0, 300];
    const use = read.filters[0];
    const toPage = svgs.mul(use.e, base);
    const [rx0, ry0, rx1, ry1] = use.region;
    const [W, H] = [Math.round(2 * (rx1 - rx0)), Math.round(2 * (ry1 - ry0))];
    const m = [2 * (rx1 - rx0), 0, 0, 2 * (ry1 - ry0), 2 * rx0, 300 - 2 * ry1];
    const laid = svgs.filterExpected(use, m, W, H, toPage);
    const data = new Uint8Array(W * H * 4);
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const k = 4 * ((j - laid.gj0) * laid.GW + (i - laid.gi0));
        const a = laid.expected.data[k + 3];
        const px = [0, 1, 2].map((c) => (a > 0 ? laid.expected.data[k + c] / a : 0));
        data.set(
          [...px.map((v: number) => Math.round(v * 255)), Math.round(a * 255)],
          4 * (j * W + i),
        );
      }
    const paint = {
      page: 1,
      order: 0,
      m,
      width: W,
      height: H,
      alpha: 1,
      clips: [],
      pixels: { width: W, height: H, data },
    };
    assert.equal(svgs.filterDifference(use, paint, toPage), null, "the source's own run");
    const wider = { ...use, primitives: [{ ...use.primitives[0], attrs: { stddeviation: "3" } }] };
    assert.match(String(svgs.filterDifference(wider, paint, toPage)), /: \d+ of \d+ pixels differ/);
    assert.match(
      String(svgs.filterDifference(use, { ...paint, alpha: 0.5 }, toPage)),
      /at opacity 0\.50, 1\.00/,
    );
    // An image of only the left half: what the filter paints on the right lies beyond it.
    const half = Math.floor(W / 2);
    const left = new Uint8Array(half * H * 4);
    for (let j = 0; j < H; j++)
      left.set(data.subarray(4 * j * W, 4 * (j * W + half)), 4 * j * half);
    const cropped = {
      ...paint,
      m: [m[0] * (half / W), 0, 0, m[3], m[4], m[5]],
      width: half,
      pixels: { width: half, height: H, data: left },
    };
    assert.match(
      String(svgs.filterDifference(use, cropped, toPage)),
      /paints \d+ pixel\(s\) beyond the image/,
    );
    // A drawing of labels alone is placed by its labels (it passed unchecked): two labels, runs
    // where Chrome would set them; one moved fails, though either alone could place the drawing.
    const words = svgs.readSvg(
      `<svg viewBox="0 0 100 50" width="100" height="50"><text x="10" y="20" font-size="10">Alpha</text><text x="60" y="40" font-size="10">Omega</text></svg>`,
    );
    const runFor = (l: { text: string; x: number; y: number }, dx = 0) => ({
      page: 1,
      text: l.text,
      x: 2 * l.x + dx,
      y: 300 - 2 * l.y,
      width: 60,
      size: 20,
      dx: 1,
      dy: 0,
      styles: [{ font: "AAAAAA+ArialMT", fill: [0, 0, 0], alpha: 1, mode: 0, size: 20 }],
    });
    const labelRuns = words.labels.map((l: { text: string; x: number; y: number }) => runFor(l));
    assert.deepEqual(svgs.compareSvg(words, [], labelRuns, new Set()).problems, []);
    const moved = [labelRuns[0], runFor(words.labels[1], 25)];
    assert.ok(
      svgs
        .compareSvg(words, [], moved, new Set())
        .problems.some((p: string) => /the label "\w+" not where its source puts it/.test(p)),
      "a label moved",
    );
    // The opacity is the image's, applied after the filter: its content is read at full strength.
    assert.equal(read.filters[1].alpha, 0.6);
    assert.equal(read.filters[1].content[0].fillAlpha, 1);

    // 4. End to end: Chrome draws each as one image, and the build PASSES -- the images counted.
    const dir = join(work, "task18-8i");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_8I}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    has(r.out, /graphics: 10 image paint\(s\), 10 expected/);
  },
);

// Group 8j: what was still refused -- a <switch>, conditional attributes, a foreignObject, an SVG
// <image>, a mask in a mask, and selectors with sibling combinators and pseudo-classes.
const SVG_IN_SVG = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="#c03020"/></svg>')}`;
const PROBE_8J = `<svg viewBox="0 0 300 100" width="600" height="200" xmlns="http://www.w3.org/2000/svg">
<style>.j8 rect:nth-child(3) { fill: #cc0000 } .j8 .a + rect { stroke: #0000cc; stroke-width: 3 } .j8 rect:not(.a) { fill-opacity: 0.8 } .j8 [data-k^="ze"] { fill: #00aa00 } .j8 rect:hover { fill: #ffff00 }</style>
<defs><mask id="j8-a"><rect width="300" height="100" fill="#808080"/></mask><mask id="j8-b"><rect x="0" y="0" width="100" height="100" fill="#ffffff"/></mask></defs>
<switch><rect x="10" y="10" width="20" height="10" fill="#008800" systemLanguage="xx"/><rect x="40" y="10" width="20" height="10" fill="#000088"/><rect x="70" y="10" width="20" height="10" fill="#880000"/></switch>
<rect x="100" y="10" width="10" height="10" fill="#111111" systemLanguage="en-GB"/><rect x="115" y="10" width="10" height="10" fill="#222222" systemLanguage="fr"/><rect x="130" y="10" width="10" height="10" fill="#333333" requiredExtensions="x"/>
<foreignObject x="150" y="5" width="140" height="25"><div xmlns="http://www.w3.org/1999/xhtml" style="font:10px sans-serif">Qwixel 17.25 kN</div></foreignObject>
<image x="10" y="35" width="40" height="20" href="${SVG_IN_SVG}"/>
<g mask="url(#j8-a)"><rect x="60" y="35" width="80" height="20" fill="#008800" mask="url(#j8-b)"/></g>
<g class="j8"><rect class="a" x="10" y="70" width="20" height="20"/><rect x="40" y="70" width="20" height="20"/><rect class="b" x="70" y="70" width="20" height="20"/><rect data-k="zero" x="100" y="70" width="20" height="20"/></g>
</svg>`;

test(
  "class B, task 18 group 8j: switch, languages, foreignObject, an SVG image, nested masks, selectors",
  { timeout: TIMEOUT },
  async () => {
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    const read = svgs.readSvg(PROBE_8J);
    assert.deepEqual(read.unread, []);
    const hexOf = (c: number[] | null) =>
      c
        ? `#${c
            .map((v) =>
              Math.round(v * 255)
                .toString(16)
                .padStart(2, "0"),
            )
            .join("")}`
        : "none";
    const fills = read.shapes.map((s: { fill: number[] | null }) => hexOf(s.fill));
    // the switch draws its first child that passes (not #008800, not #880000); en-GB passes, fr and
    // requiredExtensions do not (measured with the render at en-US)
    assert.deepEqual(fills.slice(0, 2), ["#000088", "#111111"]);
    assert.ok(
      !fills.includes("#008800") || fills.indexOf("#008800") > 2,
      "the switch's failing child",
    );
    assert.ok(!fills.includes("#222222") && !fills.includes("#333333"));
    // the SVG image: its rect fitted 2x into the box at (10, 35), clipped to it
    const img = read.shapes[2];
    assert.equal(hexOf(img.fill), "#c03020");
    assert.deepEqual(
      svgs.mul(img.e, [1, 0, 0, 1, 0, 0]).map((v: number) => +v.toFixed(6)),
      [2, 0, 0, 2, 10, 35],
    );
    // its clips: the drawing's viewport, the image's box (10..50 x 35..55), its own root's viewport
    const boxes = img.clips.map((c: { parts: { polygons: number[][][] }[] }) => {
      const pts = c.parts[0].polygons[0];
      return [
        Math.min(...pts.map((p) => p[0])),
        Math.min(...pts.map((p) => p[1])),
        Math.max(...pts.map((p) => p[0])),
        Math.max(...pts.map((p) => p[1])),
      ].map((v) => +v.toFixed(6));
    });
    assert.deepEqual(boxes, [
      [0, 0, 300, 100],
      [10, 35, 50, 55],
      [10, 35, 50, 55],
    ]);
    // nested masks: 0.5 (grey) times 1 inside the inner one's content (x < 100), 0 beyond it
    const masked = read.shapes[3];
    assert.ok(masked.mask?.outer, "a mask in a mask");
    assert.equal(+svgs.svgMaskValue(masked.mask, 80, 45, 0.1).toFixed(3), 0.502);
    assert.equal(svgs.svgMaskValue(masked.mask, 120, 45, 0.1), 0);
    // selectors: nth-child(3) red, the .a's next sibling stroked, :not(.a) faded, ^= green, :hover never
    const sel = read.shapes.slice(4);
    assert.deepEqual(
      sel.map((s: { fill: number[] | null }) => hexOf(s.fill)),
      ["#000000", "#000000", "#cc0000", "#00aa00"],
    );
    assert.deepEqual(
      sel.map((s: { stroke: number[] | null }) => hexOf(s.stroke)),
      ["none", "#0000cc", "none", "none"],
    );
    assert.deepEqual(
      sel.map((s: { fillAlpha: number }) => s.fillAlpha),
      [1, 0.8, 0.8, 0.8],
    );
    // the foreignObject: its text, its box
    assert.equal(read.foreign.length, 1);
    assert.equal(read.foreign[0].text, "Qwixel 17.25 kN");
    // ...printed inside its box passes; printed below it fails
    const base = [2, 0, 0, -2, 0, 300];
    const box = read.foreign[0].box.map(([x, y]: number[]) => [2 * x, 300 - 2 * y]);
    const printedAt = (dy: number) => ({
      page: 1,
      text: "Qwixel 17.25 kN",
      x: box[0][0] + 2,
      y: box[0][1] - 20 - dy,
      width: 80,
      size: 20,
      dx: 1,
      dy: 0,
    });
    const only = { ...read, shapes: [read.shapes[0]], images: [], filters: [], labels: [] };
    const drawn = [
      {
        page: 1,
        order: 0,
        fill: read.shapes[0].fill,
        stroke: null,
        fillAlpha: 1,
        strokeAlpha: 1,
        lineWidth: 1,
        lines: read.shapes[0].lines,
        m: svgs.mul(read.shapes[0].e, base),
      },
    ];
    assert.deepEqual(svgs.compareSvg(only, drawn, [printedAt(0)], new Set()).problems, []);
    assert.ok(
      svgs
        .compareSvg(only, drawn, [printedAt(60)], new Set())
        .problems.some((p: string) =>
          /foreignObject text "Qwixel 17.25 kN" not printed inside its box/.test(p),
        ),
    );

    // End to end: Chrome draws all of it, and the build PASSES.
    const dir = join(work, "task18-8j");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_8J}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
  },
);

// Group 8k: :has(), and the filter primitives that now match Chrome -- fractal noise, convolution,
// diffuse light (distant, point, spot), specular light (distant), feImage of an element and of a
// PNG, a flood coloured by a stylesheet. Lights coloured, as white light on white paper shows
// nothing of its strength. The square places the drawing.
const PROBE_8K = `<svg viewBox="0 0 300 150" width="600" height="300" xmlns="http://www.w3.org/2000/svg">
<style>.k8 g:has(> circle) rect { fill: #cc0000 } .k8 rect:has(+ circle) { stroke: #0000cc; stroke-width: 2 } .k8:has(ellipse) rect { fill-opacity: 0.5 } .k8 g:has(svg circle) rect { fill-opacity: 0.3 } .k8f feFlood { flood-color: #aa00aa }</style>
<defs>
<filter id="k8-noise"><feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="2" seed="3"/></filter>
<filter id="k8-conv"><feConvolveMatrix order="3" kernelMatrix="1 0 0 0 1 0 0 0 1" edgeMode="none"/></filter>
<filter id="k8-dist"><feDiffuseLighting surfaceScale="3" lighting-color="#ffeecc"><feDistantLight azimuth="45" elevation="40"/></feDiffuseLighting></filter>
<filter id="k8-point"><feDiffuseLighting surfaceScale="2" lighting-color="#ccddff"><fePointLight x="160" y="70" z="30"/></feDiffuseLighting></filter>
<filter id="k8-spot"><feDiffuseLighting surfaceScale="2" lighting-color="#ff3300"><feSpotLight x="230" y="20" z="40" pointsAtX="240" pointsAtY="50" pointsAtZ="0" specularExponent="2" limitingConeAngle="40"/></feDiffuseLighting></filter>
<filter id="k8-spec"><feSpecularLighting surfaceScale="2" specularConstant="1.2" specularExponent="8" lighting-color="#ff3300"><feDistantLight azimuth="30" elevation="50"/></feSpecularLighting></filter>
<rect id="k8-src" x="10" y="8" width="15" height="10" fill="#0000cc"/>
<filter id="k8-el"><feImage href="#k8-src"/></filter>
<filter id="k8-png"><feImage href="data:image/png;base64,${PNG_4X2}" x="195" y="65" width="30" height="20" preserveAspectRatio="none"/></filter>
<filter id="k8-flood" class="k8f"><feFlood class="k8f" flood-opacity="0.5"/></filter>
</defs>
<rect x="10" y="10" width="50" height="30" fill="#cc6600" filter="url(#k8-noise)"/>
<rect x="80" y="10" width="50" height="30" fill="#cc6600" filter="url(#k8-conv)"/>
<rect x="150" y="10" width="50" height="30" fill="#cc6600" filter="url(#k8-dist)"/>
<rect x="220" y="10" width="50" height="30" fill="#cc6600" filter="url(#k8-spot)"/>
<rect x="145" y="60" width="30" height="30" fill="#cc6600" filter="url(#k8-point)"/>
<rect x="10" y="60" width="50" height="30" fill="#cc6600" filter="url(#k8-spec)"/>
<rect x="80" y="60" width="50" height="30" fill="#cc6600" filter="url(#k8-el)"/>
<rect x="190" y="60" width="50" height="30" fill="#cc6600" filter="url(#k8-png)"/>
<rect x="10" y="110" width="50" height="30" fill="#cc6600" filter="url(#k8-flood)"/>
<g class="k8"><g><rect x="80" y="110" width="10" height="10"/><circle cx="95" cy="115" r="4"/></g><g><rect x="110" y="110" width="10" height="10"/></g><rect x="130" y="110" width="10" height="10"/><circle cx="150" cy="115" r="4"/></g>
<rect x="285" y="135" width="10" height="10" fill="#333333"/>
</svg>`;

test(
  "class B, task 18 group 8k: :has(), and filter primitives that match Chrome's",
  { timeout: TIMEOUT },
  async () => {
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    const fx = await import(pathToFileURL(join(ROOT, "src", "report_filter.ts")).href);
    const read = svgs.readSvg(PROBE_8K);
    assert.deepEqual(read.unread, []);
    // :has(): the group holding a circle child is red; the rect followed by a circle is stroked;
    // nothing holds an ellipse
    const hexOf = (c: number[] | null) =>
      c
        ? `#${c
            .map((v) =>
              Math.round(v * 255)
                .toString(16)
                .padStart(2, "0"),
            )
            .join("")}`
        : "none";
    const small = read.shapes.filter((s: { lines: { points: number[][] }[] }) => {
      const xs = s.lines.flatMap((l) => l.points.map((p) => p[0]));
      return (
        Math.max(...xs) - Math.min(...xs) <= 10.001 &&
        Math.min(...xs) >= 80 &&
        Math.max(...xs) <= 155
      );
    });
    assert.deepEqual(
      small.map((s: { fill: number[] | null }) => hexOf(s.fill)),
      ["#cc0000", "#000000", "#000000", "#000000", "#000000"],
    );
    assert.deepEqual(
      small.map((s: { stroke: number[] | null }) => hexOf(s.stroke)),
      ["#0000cc", "none", "none", "#0000cc", "none"],
    );
    // :has(ellipse) matches nothing; :has(svg circle) is anchored at the group -- no <svg> inside
    // it, though the drawing's own root holds the circle (unanchored, it would match)
    assert.ok(
      small.every((s: { fillAlpha: number }) => s.fillAlpha === 1),
      "no :has() fading",
    );
    // What still differs from Chrome is named, never judged.
    const refused = (f: string) =>
      svgs.readSvg(
        `<svg width="10" height="10"><defs><filter id="f">${f}</filter></defs><rect width="9" height="9" filter="url(#f)"/></svg>`,
      ).unread;
    // (turbulence of type "turbulence" and feDisplacementMap now match: part 3, run below)
    assert.deepEqual(refused('<feTurbulence baseFrequency="0.1"/>'), []);
    assert.deepEqual(refused('<feDisplacementMap in2="SourceGraphic"/>'), []);
    // (stitched noise matches since part 5, by Skia's raster stage)
    assert.deepEqual(
      refused('<feTurbulence type="fractalNoise" baseFrequency="0.1" stitchTiles="stitch"/>'),
      [],
    );
    // (feTile matches since part 4: Skia's rounding in, on device pixels)
    assert.deepEqual(refused("<feTile/>"), []);
    // (specular light from a spot matches since part 3: an edge's thin strip, by 64)
    assert.deepEqual(refused("<feSpecularLighting><feSpotLight/></feSpecularLighting>"), []);
    // The primitives against values worked by hand.
    //   a flat surface lit straight down: N.L = 1, so diffuse gives kd times the light
    const flat = fx.blank(5, 5);
    for (let k = 0; k < 25; k++) flat.data[4 * k + 3] = 1;
    const lit = fx.lighting(flat, false, 1, 0.5, 1, [1, 0.5, 0.25], {
      kind: "distant",
      azimuth: 0,
      elevation: 90,
    });
    assert.deepEqual(
      Array.from(lit.data.slice(48, 52) as Float64Array).map((v) => +v.toFixed(6)),
      [0.5, 0.25, 0.125, 1],
    );
    //   a convolution's kernel is applied turned: its top-left weighs the source pixel down-right
    //   (Filter Effects 1 § 15.13), so a lone dot comes out up-left
    const dot = fx.blank(3, 3);
    dot.data.set([1, 1, 1, 1], 4 * 4);
    const conv = fx.convolve(dot, [3, 3], [1, 0, 0, 0, 0, 0, 0, 0, 0], 1, 0, [1, 1], "none", false);
    assert.equal(conv.data[3], 1, "the dot moved up-left");
    assert.equal(conv.data[4 * 8 + 3], 0);
    //   a tile repeats its region
    const cell = fx.blank(6, 2);
    cell.data.set([1, 0, 0, 1], 0);
    const tiled = fx.tile(cell, [0, 0, 2, 2]);
    assert.equal(tiled.data[4 * 2 + 3], 1, "the cell's first pixel again two along");

    // End to end: Chrome draws each, and the build PASSES.
    const dir = join(work, "task18-8k");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_8K}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
  },
);

// Group 8k part 2: an feImage whose subregion leaves its filter region (Chrome samples the PNG
// bilinearly into device pixels) -- and one the viewport cuts away, which Chrome paints as nothing;
// drawings made of filtered elements alone -- no shape to place them; the drawing's own viewport
// clip does.
// Group 8k part 3: turbulence of type "turbulence", and feDisplacementMap -- by fractal and by
// turbulence noise, a negative scale and other channels, a flat map, sRGB, at a fractional place.
// Measured: Chrome's noise lies half a user unit on from the device pixel's corner (part 5, from
// Skia's source; first measured here as about 1.6 device pixels past the centre); an edge's
// coverage is its area (a displacement reads one source pixel); where the map is near clear, one
// level of it moves the point anywhere, and that is doubt, not a difference.
const K83 = (id: string, filter: string, at = 'x="40" y="30"') =>
  `<svg viewBox="0 0 200 100" width="400" height="200"><defs><filter id="${id}">${filter}</filter></defs><rect x="10" y="10" width="20" height="20" fill="#333333"/><rect ${at} width="60" height="40" fill="#cc6600" filter="url(#${id})"/></svg>`;
const PROBE_8K3 = [
  K83("k83-t", '<feTurbulence baseFrequency="0.05" numOctaves="2" seed="3"/>'),
  K83(
    "k83-tb",
    '<feTurbulence baseFrequency="0.05" numOctaves="2" seed="3"/>',
    'x="41.3" y="29.7"',
  ),
  K83(
    "k83-d",
    '<feTurbulence baseFrequency="0.05" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="6" xChannelSelector="R" yChannelSelector="G"/>',
  ),
  K83(
    "k83-dn",
    '<feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves="2" seed="5" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="-8" xChannelSelector="B" yChannelSelector="A"/>',
  ),
  K83(
    "k83-df",
    '<feFlood flood-color="#c08040" result="m"/><feDisplacementMap in="SourceGraphic" in2="m" scale="12" xChannelSelector="R" yChannelSelector="B"/>',
  ),
  K83(
    "k83-ds",
    '<feTurbulence type="fractalNoise" baseFrequency="0.06" seed="2" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="10" xChannelSelector="G" yChannelSelector="R"/>',
    'x="41.3" y="29.7"',
  ).replace('<filter id="k83-ds">', '<filter id="k83-ds" color-interpolation-filters="sRGB">'),
  K83(
    "k83-s",
    '<feSpecularLighting surfaceScale="2" specularConstant="1" specularExponent="10" lighting-color="#ff3300"><feSpotLight x="60" y="20" z="40" pointsAtX="70" pointsAtY="50" pointsAtZ="0" specularExponent="2" limitingConeAngle="40"/></feSpecularLighting>',
  ),
  K83(
    "k83-s2",
    '<feSpecularLighting surfaceScale="3" specularConstant="1.3" specularExponent="20" lighting-color="#0044ff"><feSpotLight x="110" y="60" z="30" pointsAtX="70" pointsAtY="50" pointsAtZ="0" specularExponent="1" limitingConeAngle="30"/></feSpecularLighting>',
  ),
].join("\n");

test(
  "class B, task 18 group 8k part 3: turbulence and displacement, as Chrome draws them",
  { timeout: TIMEOUT },
  async () => {
    const dir = join(work, "task18-8k3");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_8K3}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    // the sample's own image and the eight filtered elements
    has(r.out, /graphics: 9 image paint\(s\), 9 expected/, /PASS/);

    // An edge a hair inside a pixel: its thin strip must be in the source the filter runs on.
    // Placed exactly, without Chrome or a page: a pass-through filter (an offset of nothing) on a
    // rectangle whose top falls at lattice row 19.98 -- a pixel a 300 dpi device pixel, so the
    // lattice is the image's own. Row 19 holds a 2 % strip: one of 64 sample rows (four levels of
    // alpha); 16 by 16 points (the deepest at row 19.969) find nothing. This holds whatever the
    // sample report's layout; the build below only shows Chrome agrees.
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    const u = 72 / 300; // user units a lattice pixel, at a point a unit
    const read = svgs.readSvg(
      `<svg width="24" height="24"><defs><filter id="p" filterUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><feOffset dx="0" dy="0"/></filter></defs><rect x="2" y="${(19.98 * u).toFixed(6)}" width="20" height="10" fill="#000000" filter="url(#p)"/></svg>`,
    );
    const use = read.filters[0];
    const toPage = [1, 0, 0, -1, 0, 1000];
    const n = Math.round(24 / u);
    const laid = svgs.filterExpected(use, [24, 0, 0, 24, 0, 1000 - 24], n, n, toPage);
    const alphaAt = (row: number) =>
      Math.round(laid.expected.data[4 * ((row - laid.gj0) * laid.GW + (50 - laid.gi0)) + 3] * 255);
    assert.equal(alphaAt(18), 0, "row 18 is clear");
    assert.ok(alphaAt(19) >= 3 && alphaAt(19) <= 6, `row 19 holds the strip: ${alphaAt(19)}`);
    assert.equal(alphaAt(20), 255, "row 20 is covered");

    // A near-clear map lands anywhere within scale / 2 of the pixel -- not of the point it reads
    // (2026-11-10: CI's Linux Chrome read alpha 1.7 levels as G = 1.0 and drew three pixels the
    // rule had searched short of). Column 0, scale 12: the source is opaque from row 23 down;
    // the map at row 17 reads G = 0.3565 (row 15.28), so only a search to row 17 + 6 finds it.
    const filters = await import(pathToFileURL(join(ROOT, "src", "report_filter.ts")).href);
    const column = (rows: number, fill: (j: number) => number[]) => {
      const r = filters.blank(1, rows);
      for (let j = 0; j < rows; j++) r.data.set(fill(j), 4 * j);
      return r;
    };
    const src = column(40, (j) => (j >= 23 ? [0.8, 0.4, 0, 1] : [0, 0, 0, 0]));
    const doubtWith = (alpha: number) => {
      const map = column(40, () => [0.25 * alpha, 0.3565 * alpha, 0, alpha]);
      const doubt = new Uint8Array(40);
      filters.displacement(src, map, 0, 12, 0, 1, doubt);
      return doubt[17];
    };
    assert.equal(doubtWith(1.7 / 255), 1, "a near-clear map's reach stops short of scale / 2");
    assert.equal(doubtWith(1), 0, "a solid map is doubted -- one level moves it 0.05 pixel");

    // The very document measured -- the sample with this one drawing after it -- whose
    // rectangle's top falls at lattice row 19.98 on Chrome's pixels (77 pixels off before).
    const strip = join(work, "task18-8k3-strip");
    mkdirSync(strip, { recursive: true });
    writeFileSync(
      join(strip, "member_0_report.html"),
      sample.replace(
        /<\/body>/i,
        () =>
          `${K83(
            "f",
            '<feSpecularLighting surfaceScale="2" specularConstant="1" specularExponent="10" lighting-color="#ff3300"><feSpotLight x="60" y="20" z="40" pointsAtX="70" pointsAtY="50" pointsAtZ="0" specularExponent="2" limitingConeAngle="40"/></feSpecularLighting>',
          )}</body>`,
      ),
    );
    const s = run([MAIN, strip, join(strip, "out", "c.pdf")]);
    assert.equal(s.code, 0, tail(s.out));
  },
);

// Group 8k part 4: feTile. Chrome runs a filter holding one at the image's own pixels (72 dpi) and
// writes the result as one tiling-pattern fill; the tile's corner is floored to a pixel, its size
// rounded; the PDF's fill is read on its cell's own pixels. Four tiles: two at fractional corners,
// one whose corner falls at x.517 of a pixel, one of another width.
const TILE = (id: string, flood: string, offset: string) =>
  K83(
    id,
    `<feFlood flood-color="#00aa00" ${flood} result="f"/><feOffset in="f" ${offset} result="o"/><feTile in="o"/>`,
  );
const PROBE_8K4 = [
  TILE("k84-a", 'x="40" y="30" width="10" height="10"', 'dx="2" dy="2"'),
  TILE("k84-b", 'x="40" y="30" width="13" height="10"', 'dx="2" dy="2"'),
  TILE("k84-c", 'x="41.3" y="30.4" width="10" height="10"', 'dx="2" dy="2"'),
  TILE("k84-d", 'x="40" y="30" width="10" height="10"', 'dx="3" dy="0"'),
].join("\n");

// Group 9a (owner, 2026-11-09: "Text styling (weight, colour, size of HTML text and SVG labels)
// should match the html as close as possible"): each label's weight, style, colour and size, by
// attribute, by inheritance, relative (`bolder`, `lighter`) and by a stylesheet rule.
const PROBE_9A = `<svg viewBox="0 0 300 120" width="600" height="240"><style>.heavy{font-weight:900}.slant{font-style:italic}</style>
<text x="10" y="20" font-size="12">plain label</text>
<text x="10" y="40" font-size="12" font-weight="bold">bold label</text>
<text x="10" y="60" font-size="12" font-style="italic">italic label</text>
<text x="10" y="80" font-size="12" fill="#c00000">red label</text>
<text x="10" y="105" font-size="20">large label</text>
<g font-weight="bold"><text x="160" y="20" font-size="12" font-weight="lighter">lighter label</text><text x="160" y="40" font-size="12">inherited bold</text></g>
<text x="160" y="60" font-size="12" class="heavy slant">ruled label</text>
<g fill="#0000cc"><text x="160" y="80" font-size="12" style="font-weight:bolder">bolder blue</text></g>
<g font-weight="bold"><text x="160" y="100" font-size="12" font-weight="bolder">bolder than bold</text></g>
</svg>`;

test(
  "class B, task 18 group 9a: SVG labels drawn in the weight, style, colour and size their sources give",
  { timeout: TIMEOUT },
  async () => {
    // Chrome agrees with the reader's cascade: the sample with the probe drawing after it PASSES.
    const dir = join(work, "task18-9a");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_9A}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    has(r.out, /PASS/);

    // The reader's computed styles, without Chrome.
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    const read = svgs.readSvg(PROBE_9A);
    const by = (t: string) => read.labels.find((l: { text: string }) => l.text === t);
    const expect: Array<[string, number, boolean, string]> = [
      ["plain label", 400, false, "0,0,0"],
      ["bold label", 700, false, "0,0,0"],
      ["italic label", 400, true, "0,0,0"],
      ["red label", 400, false, "0.75,0,0"],
      ["large label", 400, false, "0,0,0"],
      ["lighter label", 400, false, "0,0,0"],
      ["inherited bold", 700, false, "0,0,0"],
      ["ruled label", 900, true, "0,0,0"],
      ["bolder blue", 700, false, "0,0,0.8"],
      ["bolder than bold", 900, false, "0,0,0"],
    ];
    for (const [t, weight, italic, fill] of expect) {
      const l = by(t);
      assert.ok(l, `no label "${t}"`);
      assert.equal(l.weight, weight, `${t}: weight`);
      assert.equal(l.italic, italic, `${t}: italic`);
      assert.equal(l.fill.map((v: number) => Number(v.toFixed(2))).join(","), fill, `${t}: fill`);
    }
    assert.deepEqual(read.unread, []);
    //    A tspan drawn otherwise inside its text is named, never passed as one style.
    const mixed = svgs.readSvg(
      '<svg width="100" height="40"><text x="5" y="20">a <tspan font-weight="bold">b</tspan></text></svg>',
    );
    assert.match(mixed.unread.join(), /tspan.*another weight, style or colour/);

    // The judgement, without Chrome: each kind of difference is refused, and named.
    const label = { text: "x", x: 0, y: 0, anchor: "start", size: 12, e: [1, 0, 0, 1, 0, 0] };
    const pdfRun = (font: string, fill = [0, 0, 0], size = 12, mode = 0) => ({
      page: 1,
      text: "x",
      x: 0,
      y: 0,
      width: 5,
      size,
      dx: 1,
      dy: 0,
      styles: [{ font, fill, alpha: 1, mode, size }],
    });
    const judge = (l: object, r: object) => svgs.labelStyleProblem({ ...label, ...l }, r, 12);
    const black = { fill: [0, 0, 0], weight: 400, italic: false };
    assert.equal(judge(black, pdfRun("AAAAAA+ArialMT")), null);
    assert.equal(judge({ ...black, weight: 700 }, pdfRun("AAAAAA+Arial-BoldMT")), null);
    assert.equal(
      judge({ ...black, weight: 700 }, pdfRun("AAAAAA+NoBoldFace", [0, 0, 0], 12, 2)),
      null,
      "synthetic bold",
    );
    assert.equal(judge({ ...black, italic: true }, pdfRun("AAAAAA+Arial-ItalicMT")), null);
    //    A face with no italic (Arial-Black, measured) is slanted by Chrome: only its skew says so.
    const slanted = pdfRun("AAAAAA+Arial-Black");
    slanted.styles[0] = { ...slanted.styles[0], skew: 0.21 } as (typeof slanted.styles)[0];
    assert.equal(judge({ ...black, weight: 900, italic: true }, slanted), null, "synthetic italic");
    assert.match(String(judge({ ...black, weight: 900 }, slanted)), /printed italic/);
    const refused: Array<[string, object, object, RegExp]> = [
      [
        "bold lost",
        { ...black, weight: 700 },
        pdfRun("AAAAAA+ArialMT"),
        /printed not bold \(ArialMT\), its source at weight 700/,
      ],
      ["bold added", black, pdfRun("AAAAAA+Arial-BoldMT"), /printed bold/],
      ["italic lost", { ...black, italic: true }, pdfRun("AAAAAA+ArialMT"), /printed upright/],
      ["italic added", black, pdfRun("AAAAAA+Arial-ItalicMT"), /printed italic/],
      [
        "another colour",
        { ...black, fill: [0.8, 0, 0] },
        pdfRun("AAAAAA+ArialMT"),
        /printed in #000000, its source in #cc0000/,
      ],
      [
        "another size",
        black,
        pdfRun("AAAAAA+ArialMT", [0, 0, 0], 13),
        /printed at 13\.00 pt, its source at 12\.00 pt/,
      ],
      [
        "no style read",
        black,
        { ...pdfRun("AAAAAA+ArialMT"), styles: [] },
        /a style the PDF does not say/,
      ],
    ];
    for (const [what, l, r2, why] of refused) {
      const got = judge(l, r2);
      assert.ok(got, `${what}: passed`);
      assert.match(got, why, what);
    }
  },
);

// Group 9b (owner, 2026-11-10: "proceed with 9b"): the report's own text in the weight, style,
// colour and size its source gives it -- by element, by inline style, by a rule through the
// table's implicit <tbody>, by the shorthand, by opacity.
const PROBE_9B = `<style>#probe9b>table>tbody>tr>td.cellish{font-weight:bold}</style>
<div id="probe9b"><p><b>Boldword</b> <i>Slantword</i> <span style="color:#c00000">Redword</span> <span style="font-size:20px">Bigword</span> <span style="font: italic bold 15px Arial">Shortword</span> <span style="opacity:0.5">Fadedword</span></p>
<h4>Headword</h4><table><tr><td class="cellish">Cellword</td><td>Plainword</td></tr></table></div>`;

test(
  "class B, task 18 group 9b: HTML text printed in the weight, style, colour and size its source gives",
  { timeout: TIMEOUT },
  async () => {
    // Chrome agrees: the sample with the probe after it PASSES, every word of it compared.
    const dir = join(work, "task18-9b");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_9B}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    has(r.out, /PASS/);
    // ...every word JUDGED: one the reading lost (glued to its neighbour, unpaired) would be left
    // to the word check, and pass here unseen.
    const styled = /styling: +(\d+) of (\d+) word\(s\) judged/.exec(r.out);
    assert.ok(styled && Number(styled[2]) > 700, `words styled: ${styled?.[0]}`);
    assert.equal(styled[1], styled[2], "a source word not judged");

    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    const st = await import(pathToFileURL(join(ROOT, "src", "report_style.ts")).href);
    // The reading, without Chrome: each probe word's style.
    const doc = `<html><body>${PROBE_9B}<script>jQuery('#report').css('visibility','visible')</script></body></html>`;
    const css = /<style>([\s\S]*?)<\/style>/.exec(PROBE_9B)?.[1] ?? "";
    const { words, unread } = st.styledWords(core.readerBody(doc), css, null);
    assert.deepEqual(unread, []);
    const of = (w: string) => words.find((x: { word: string }) => x.word === w)?.style;
    const want: Array<[string, boolean, boolean, string, number, number]> = [
      ["boldword", true, false, "0,0,0", 1, 16],
      ["slantword", false, true, "0,0,0", 1, 16],
      ["redword", false, false, "0.75,0,0", 1, 16],
      ["bigword", false, false, "0,0,0", 1, 20],
      ["shortword", true, true, "0,0,0", 1, 15],
      ["fadedword", false, false, "0,0,0", 0.5, 16],
      ["headword", true, false, "0,0,0", 1, 16],
      ["cellword", true, false, "0,0,0", 1, 16],
      ["plainword", false, false, "0,0,0", 1, 16],
    ];
    for (const [w, bold, italic, colour, alpha, size] of want) {
      const s = of(w);
      assert.ok(s, `no ${w}`);
      assert.deepEqual(
        [
          s.bold,
          s.italic,
          s.colour.map((v: number) => Number(v.toFixed(2))).join(","),
          s.alpha,
          s.size,
        ],
        [bold, italic, colour, alpha, size],
        w,
      );
    }
    //    Maths, drawings and scripts are not text here.
    const maths = core.buildMathRegex(core.parseDelimiters("<p>$$x$$</p>"));
    const m = st.styledWords(
      core.readerBody(
        "<body><p>Before $$\\text{Hidden}$$ after</p><svg><text>Labelled</text></svg></body>",
      ),
      "",
      maths,
    );
    assert.deepEqual(
      m.words.map((x: { word: string }) => x.word),
      ["before", "after"],
    );
    //    An inline element joins what is either side of it: one word, in its first letter's style.
    const joined = st.styledWords(
      core.readerBody("<body><p>Sum<b>mary</b> line</p></body>"),
      "",
      null,
    );
    assert.deepEqual(
      joined.words.map((x: { word: string; style: { bold: boolean } }) => [x.word, x.style.bold]),
      [
        ["summary", false],
        ["line", false],
      ],
    );

    // The judgement, without Chrome: printed at the print's scale (measured from the words).
    const style = (o: object) => ({
      bold: false,
      italic: false,
      colour: [0, 0, 0],
      alpha: 1,
      size: 13,
      ...o,
    });
    const words2 = (list: Array<[string, object]>) =>
      list.map(([word, o]) => ({ word, style: style(o) }));
    const source = words2([
      ["alpha", {}],
      ["alpha", {}],
      ["beta", { bold: true }],
      ["gamma", { italic: true }],
      ["delta", { colour: [0, 0, 1] }],
      ["eps", { size: 20 }],
      ["zeta", { alpha: 0.5 }],
    ]);
    const half = (o: object) => style({ ...o, size: (style(o).size as number) * 0.55 });
    const printed = (edit: Record<string, object> = {}) =>
      source.map((w: { word: string; style: object }) => ({
        word: w.word,
        style: half({ ...w.style, ...(edit[w.word] ?? {}) }),
      }));
    const ok = st.compareStyles(source, printed());
    assert.deepEqual(ok.problems, []);
    assert.equal(Number(ok.scale.toFixed(2)), 0.55, "the print's scale, measured");
    const refused: Array<[string, Record<string, object>, RegExp]> = [
      [
        "bold lost",
        { beta: { bold: false } },
        /"beta": 1 of its 1 printed otherwise than its source -- wanted bold upright #000000 alpha 1\.00 at 13 px; printed regular upright #000000 alpha 1\.00 at 13 px/,
      ],
      ["italic lost", { gamma: { italic: false } }, /"gamma": .*wanted regular italic/],
      [
        "colour changed",
        { delta: { colour: [0, 0, 0] } },
        /"delta": .*wanted regular upright #0000ff/,
      ],
      ["size changed", { eps: { size: 13 } }, /"eps": .*wanted .* at 20 px; printed .* at 13 px/],
      [
        "alpha changed",
        { zeta: { alpha: 1 } },
        /"zeta": .*wanted regular upright #000000 alpha 0\.50/,
      ],
    ];
    for (const [what, edit, why] of refused) {
      const got = st.compareStyles(source, printed(edit)).problems.join("; ");
      assert.match(got, why, what);
    }
    //    One occurrence of two printed otherwise: counted, not passed.
    const once = printed();
    once[1] = { ...once[1], style: half({ bold: true }) };
    assert.match(
      st.compareStyles(source, once).problems.join(),
      /"alpha": 1 of its 2 printed otherwise/,
    );
    //    A word the PDF does not print at all (cut by a wrap, or lost) is the word check's to name.
    const wrapped = printed().filter((w: { word: string }) => w.word !== "beta");
    const leftOut = st.compareStyles(source, wrapped);
    assert.deepEqual(leftOut.problems, []);
    assert.equal(leftOut.judged, source.length - 1, "a word not printed counted as judged");
    //    A maths symbol set straight after a word stays apart from it on the printed side.
    const run2 = {
      page: 1,
      text: "Bending MomentM",
      x: 0,
      y: 0,
      width: 1,
      size: 1,
      dx: 1,
      dy: 0,
      pieces: [
        { at: 0, style: { font: "AAAAAA+ArialMT", fill: [0, 0, 0], alpha: 1, mode: 0, size: 7 } },
        {
          at: 14,
          style: {
            font: "BAAAAA+MathJax_Math-Italic",
            fill: [0, 0, 0],
            alpha: 1,
            mode: 0,
            size: 7,
          },
        },
      ],
    };
    assert.deepEqual(
      st.printedWords(run2).map((x: { word: string }) => x.word),
      ["bending", "moment"],
    );
    //    The tree: a stray end tag never leaves its table.
    const tree = st.parseHtml("<div><table><tr><td>x</div><td>y</td></tr></table></div>");
    const tbody = tree.children[0].children[0].children[0];
    assert.equal(tbody.tag, "tbody");
    assert.equal(tbody.children[0].children.length, 2, "both cells in the one row");
  },
);

// Group 9a, what it left (owner, 2026-11-10: "scope the part that is not covered yet and provide
// the fix"): the `font` shorthand; sizes with units; and the HTML a drawing stands in -- its text
// inherits weight, style, size and colour from it, and the report's selectors reach through it.
const PROBE_9A2 = `<style>.diagram text.ruled{font-weight:900}</style>
<table><tr><th><svg viewBox="0 0 200 40" width="400" height="80"><text x="5" y="25">in a th cell</text></svg></th></tr></table>
<p><b><i><svg viewBox="0 0 200 40" width="400" height="80"><text x="5" y="25" font-size="10pt">bold italic pt</text></svg></i></b></p>
<div class="diagram" style="color:#aa0000"><svg viewBox="0 0 300 60" width="600" height="120"><text x="5" y="20" style="font: italic bold 14px Arial">by shorthand</text><text x="5" y="40" class="ruled" font-size="1.2em">ruled through</text><text x="160" y="40" fill="currentColor">its div's colour</text></svg></div>
<h3><svg viewBox="0 0 200 40" width="400" height="80"><text x="5" y="25">heading size</text></svg></h3>`;

test(
  "class B, task 18 group 9a part 2: the font shorthand, sizes with units, the HTML around a drawing",
  { timeout: TIMEOUT },
  async () => {
    // Chrome agrees: the sample with these four drawings after it PASSES.
    const dir = join(work, "task18-9a2");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_9A2}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    has(r.out, /PASS/);
    // ...every drawing compared: the report's own (behind its #report reveal gate) and these.
    const drew = /drawings: (\d+) shape paint/.exec(r.out);
    assert.ok(drew && Number(drew[1]) > 100, `drawings compared: ${drew?.[1]}`);

    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    // The shorthand: every longhand it omits reset; the last declaration wins; !important kept.
    const keep = new Set(["font-weight", "font-style", "font-size"]);
    const decl = (t: string) =>
      Object.fromEntries([...svgs.declarationsOf(t, keep)].map(([k, v]) => [k, v.value]));
    assert.deepEqual(decl("font: italic bold 12px/1.5 Arial"), {
      "font-style": "italic",
      "font-weight": "bold",
      "font-size": "12px",
    });
    assert.deepEqual(decl("font-weight: bold; font: 10pt serif"), {
      "font-weight": "normal",
      "font-style": "normal",
      "font-size": "10pt",
    });
    assert.equal(decl("font: 10pt serif; font-weight: 900")["font-weight"], "900");
    assert.equal(decl("font-weight: bold !important; font-weight: 300")["font-weight"], "bold");
    assert.equal(decl("font-weight: 300; font-weight: 600")["font-weight"], "600", "the last one");
    assert.deepEqual(decl("font: caption"), {
      "font-style": "system",
      "font-weight": "system",
      "font-size": "system",
    });
    assert.deepEqual(decl("font: bold 12px"), {}, "no family: invalid, dropped");
    // Sizes, in px from the parent's.
    const px = (v: string, parent = 12) => Number(svgs.fontSizePx(v, parent).toFixed(3));
    assert.equal(px("10pt"), 13.333);
    assert.equal(px("1.5em"), 18);
    assert.equal(px("150%"), 18);
    assert.equal(px("small"), 13);
    assert.equal(px("larger"), 14.4);
    assert.equal(px("2rem"), 32);
    assert.equal(px("12"), 12, "a bare number is px");
    assert.equal(px("bogus"), 12, "unreadable inherits");

    // The HTML around each drawing, by HTML's nesting; what the report's script reveals.
    const chain = (html: string) =>
      core.drawnSvgAncestors(html)[0].map((t: string) => /^<([a-z0-9]+)/i.exec(t)?.[1]);
    // (a row straight inside a table is in the <tbody> the parser makes, group 9b)
    assert.deepEqual(chain("<body><table><tr><th><svg><rect/></svg>"), [
      "html",
      "body",
      "table",
      "tbody",
      "tr",
      "th",
    ]);
    assert.deepEqual(
      chain("<body><p>a<div><svg><rect/></svg>"),
      ["html", "body", "div"],
      "p closed",
    );
    assert.deepEqual(chain("<body><table><tr><td>1<td><svg><rect/></svg>"), [
      "html",
      "body",
      "table",
      "tbody",
      "tr",
      "td",
    ]);
    assert.deepEqual(chain("<body><table><tr><td>1<tr><td><svg><rect/></svg>"), [
      "html",
      "body",
      "table",
      "tbody",
      "tr",
      "td",
    ]);
    // ...and a stray end tag never leaves its table (group 9b: it closed the table around it).
    assert.deepEqual(chain("<body><div><table><tr><td>x</div><td><svg><rect/></svg>"), [
      "html",
      "body",
      "div",
      "table",
      "tbody",
      "tr",
      "td",
    ]);
    assert.deepEqual(chain("<body><b>x</b><i><br><svg><rect/></svg>"), ["html", "body", "i"]);
    const gated =
      "<body><div id='report'><svg><rect/></svg></div><script>jQuery('#report').css('visibility', 'visible')</script></body>";
    assert.match(core.drawnSvgAncestors(gated)[0][2], /style="visibility: visible"/);
    const complex =
      "<body><div id='report'><svg><rect/></svg></div><script>jQuery('div > #report').css('visibility', 'visible')</script></body>";
    assert.match(core.drawnSvgAncestors(complex)[0][0], /data-s3d-reveal-unread/);

    // What the text inherits from them, by the cascade and the browser's own sheet.
    const label = (svg: string, around: string[], css = "") => {
      const read = svgs.readSvg(svg, css, around);
      return { ...read.labels[0], unread: read.unread };
    };
    const t = '<svg width="100" height="40"><text x="5" y="20">x</text></svg>';
    assert.equal(label(t, ["<html>", "<body>", "<th>"]).weight, 700, "th");
    assert.equal(label(t, ["<html>", "<body>", "<b>", "<b>"]).weight, 900, "b in b: bolder twice");
    assert.equal(label(t, ["<html>", "<body>", "<em>"]).italic, true, "em");
    assert.equal(
      Number(label(t, ["<html>", '<body style="font-size:13px">', "<h3>"]).size.toFixed(2)),
      15.21,
      "h3: 1.17em of the body's 13px",
    );
    assert.deepEqual(
      label(t.replace("<text", '<text fill="currentColor"'), [
        "<html>",
        "<body>",
        '<div style="color:#aa0000">',
      ]).fill.map((v: number) => Number(v.toFixed(3))),
      [0.667, 0, 0],
    );
    assert.equal(
      label(
        t.replace("<text", '<text class="r"'),
        ["<html>", "<body>", '<div class="diagram">'],
        ".diagram text.r{font-weight:900}",
      ).weight,
      900,
      "a page rule through the HTML",
    );
    const hidden = svgs.readSvg(t, "#report{visibility:hidden}", [
      "<html>",
      "<body>",
      '<div id="report">',
    ]);
    assert.equal(hidden.labels.length, 0, "a hidden ancestor hides the text");
    assert.match(
      label(t, ["<html data-s3d-reveal-unread>", "<body>"]).unread.join(),
      /reveals by a selector/,
    );
    assert.match(label(t, ["<html>", '<body style="font: caption">']).unread.join(), /system font/);
  },
);

test(
  "class B, task 18 group 8k part 4: feTile, as Chrome tiles it",
  { timeout: TIMEOUT },
  async () => {
    const dir = join(work, "task18-8k4");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_8K4}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    // a tiled filter is a FILL, not an image paint: only the sample's own image is one
    has(r.out, /graphics: 1 image paint\(s\), 1 expected/, /PASS/);

    // A coarse image (a pixel a point, at 2 points a unit: four times coarser than Chrome's device
    // pixels) is point-sampled, so judged pixel by pixel: its own expected pixels match; the same
    // moved one column do not (judged within each pixel's 3 by 3 range, they passed).
    const svgs = await import(pathToFileURL(join(ROOT, "src", "report_svg.ts")).href);
    const read = svgs.readSvg(
      TILE("k84-u", 'x="41.3" y="30.4" width="10" height="10"', 'dx="2" dy="2"'),
    );
    const use = read.filters[0];
    const toPage = svgs.mul(use.e, [2, 0, 0, -2, 0, 300]);
    const [rx0, ry0, rx1, ry1] = use.region;
    const [W, H] = [Math.round(2 * (rx1 - rx0)), Math.round(2 * (ry1 - ry0))];
    const m = [W, 0, 0, H, 2 * rx0, 300 - 2 * ry1];
    const laid = svgs.filterExpected(use, m, W, H, toPage);
    assert.equal(laid.sampled, true, "a coarse image is point-sampled");
    const image = (shift: number) => {
      const data = new Uint8Array(W * H * 4);
      for (let j = 0; j < H; j++)
        for (let i = 0; i < W; i++) {
          const from = Math.min(W - 1, Math.max(0, i - shift));
          const k = 4 * ((j - laid.gj0) * laid.GW + (from - laid.gi0));
          const a = laid.expected.data[k + 3];
          const px = [0, 1, 2].map((c) => (a > 0 ? laid.expected.data[k + c] / a : 0));
          data.set(
            [...px.map((v: number) => Math.round(v * 255)), Math.round(a * 255)],
            4 * (j * W + i),
          );
        }
      return {
        page: 1,
        order: 0,
        m,
        width: W,
        height: H,
        alpha: 1,
        clips: [],
        pixels: { width: W, height: H, data },
      };
    };
    assert.equal(svgs.filterDifference(use, image(0), toPage), null, "its own pixels");
    assert.match(
      String(svgs.filterDifference(use, image(1), toPage)),
      /: \d+ of \d+ pixels differ/,
    );
  },
);

// Group 8k part 5: stitched noise, by Skia's raster stage (read 2026-11-10): the tile is the
// subregion in user units, truncated; the frequency moved to whole cycles in it; the lattice
// wrapped once past the period, which doubles each octave; the noise at half a user unit on from
// the device pixel's corner. Two drawings at another scale (units a pixel), where a rule in device
// pixels would fail.
const STITCH = (id: string, turb: string, at = 'x="40" y="30"', viewBox = "0 0 200 100") =>
  K83(id, turb, at).replace('viewBox="0 0 200 100"', `viewBox="${viewBox}"`);
const PROBE_8K5 = [
  STITCH(
    "k85-a",
    '<feTurbulence baseFrequency="0.08 0.03" numOctaves="1" seed="1" stitchTiles="stitch"/>',
  ),
  STITCH(
    "k85-b",
    '<feTurbulence type="fractalNoise" baseFrequency="0.08 0.03" seed="1" stitchTiles="stitch"/>',
  ),
  STITCH(
    "k85-c",
    '<feTurbulence type="fractalNoise" baseFrequency="0.07 0.04" numOctaves="3" seed="7" stitchTiles="stitch"/>',
    'x="41.3" y="29.7"',
  ),
  STITCH(
    "k85-d",
    '<feTurbulence baseFrequency="0.05" numOctaves="2" seed="2" stitchTiles="stitch"/>',
  ),
  STITCH(
    "k85-e",
    '<feTurbulence baseFrequency="0.05" numOctaves="2" seed="2" stitchTiles="stitch"/>',
    'x="40" y="30"',
    "0 0 150 75",
  ),
  STITCH(
    "k85-f",
    '<feTurbulence baseFrequency="0.05" numOctaves="2" seed="3"/>',
    'x="40" y="30"',
    "0 0 150 75",
  ),
  // a subregion of fractional size: the tile 61 by 40 units (truncated), not 62 by 41
  STITCH(
    "k85-g",
    '<feTurbulence baseFrequency="0.06 0.05" numOctaves="2" seed="4" stitchTiles="stitch" x="36" y="28" width="61.7" height="40.6"/>',
  ),
].join("\n");

test(
  "class B, task 18 group 8k part 5: stitched noise, as Skia draws it",
  { timeout: TIMEOUT },
  () => {
    const dir = join(work, "task18-8k5");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_8K5}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    // the sample's own image and the seven filtered elements
    has(r.out, /graphics: 8 image paint\(s\), 8 expected/, /PASS/);
  },
);

const PROBE_8K2 = [
  `<svg viewBox="0 0 200 100" width="400" height="200"><defs><filter id="k82-p"><feImage href="data:image/png;base64,${PNG_4X2}" x="140" y="50" width="30" height="20" preserveAspectRatio="none"/></filter></defs><rect x="10" y="10" width="20" height="20" fill="#333333"/><rect x="120" y="30" width="50" height="30" fill="#cc6600" filter="url(#k82-p)"/></svg>`,
  `<svg viewBox="0 0 200 100" width="400" height="200"><defs><filter id="k82-f"><feImage href="data:image/png;base64,${PNG_4X2}" x="215" y="85" width="30" height="20" preserveAspectRatio="none"/></filter></defs><rect x="190" y="60" width="50" height="30" fill="#cc6600" filter="url(#k82-f)"/><rect x="185" y="5" width="10" height="10" fill="#333333"/></svg>`,
  // an <img> cropped by a box of the drawings' proportions, painted first: its clip is no
  // drawing's viewport (images are paired after drawings, so it is unused when they are placed)
  `<div style="width:400px;height:200px;overflow:hidden"><img src="data:image/png;base64,${PNG_4X2}" style="width:500px;height:250px;display:block"></div>`,
  `<svg viewBox="0 0 200 100" width="400" height="200"><defs><filter id="k82-b"><feGaussianBlur stdDeviation="2"/></filter></defs><rect x="40" y="30" width="60" height="40" fill="#008800" filter="url(#k82-b)"/></svg>`,
  `<svg viewBox="0 0 200 100" width="400" height="200"><defs><filter id="k82-c"><feGaussianBlur stdDeviation="2"/></filter></defs><rect x="20" y="30" width="40" height="40" fill="#008800" filter="url(#k82-c)"/><circle cx="140" cy="50" r="20" fill="#000088" filter="url(#k82-c)"/></svg>`,
].join("\n");

test(
  "class B, task 18 group 8k part 2: an feImage past its region; filtered elements alone",
  { timeout: TIMEOUT },
  () => {
    const dir = join(work, "task18-8k2");
    mkdirSync(dir, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${PROBE_8K2}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    // the sample's own image, the cropped <img>, the feImage past its region, three blurs -- none
    // for the cut-away one
    has(r.out, /graphics: 6 image paint\(s\), 6 expected/);
    has(r.out, /PASS/);
  },
);

// Linked images (owner, 2026-11-09: "a linked image must fetch the image for inclusion into the
// pdf for fidelity of the documents"): each fetched -- beside the report, in a subfolder, from the
// web -- embedded, and checked pixel for pixel against what was fetched; one that cannot be had
// stops the build by name. Before, each printed blank and the image count never knew of it.
test(
  "class B, task 18: a linked image is fetched and embedded, and checked",
  { timeout: TIMEOUT },
  async () => {
    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    // what is linked: an <img>'s src (entities decoded), else its srcset's first; an <image>'s
    // href -- never data:, #…, or the srcset beside a src
    assert.deepEqual(
      core.linkedImages(
        `<img src="a.png?x=1&amp;y=2"><img srcset="b.png 2x, c.png 3x"><img src="d.png" srcset="e.png 2x">` +
          `<img src="data:image/png;base64,AAAA"><svg><image xlink:href="f.png"/><use href="#g"/><image href="#h"/></svg>`,
      ),
      ["a.png?x=1&y=2", "b.png", "d.png", "f.png"],
    );
    //   embedded: each link double-quoted, a linked srcset and its sizes gone, its first candidate
    //   the src when there is none; every other attribute as written
    const found = new Map([
      ["b.png", "data:image/png;base64,BB"],
      ["d.png", "data:image/png;base64,DD"],
      ["f.png", "data:image/png;base64,FF"],
      ["q.png?x=1&y=2", "data:image/png;base64,QQ"],
    ]);
    //   a link read as a browser reads it: its entities decoded
    assert.equal(
      core.inlineLinkedImages(`<img src="q.png?x=1&amp;y=2">`, found),
      `<img src="data:image/png;base64,QQ">`,
    );
    assert.equal(
      core.inlineLinkedImages(
        `<img alt='x' srcset="b.png 2x" sizes="9px"><img src=d.png srcset="e.png 2x" class=k><svg><image x="1" xlink:href='f.png'/></svg><img src="z.png">`,
        found,
      ),
      `<img src="data:image/png;base64,BB" alt='x'  ><img src="data:image/png;base64,DD"  class=k><svg><image x="1" xlink:href="data:image/png;base64,FF"/></svg><img src="z.png">`,
    );
    //   typed by its bytes
    assert.equal(core.sniffImageType(Buffer.from(PNG_4X2, "base64")), "image/png");
    assert.equal(
      core.sniffImageType(new TextEncoder().encode('<?xml version="1.0"?>\n<svg/>')),
      "image/svg+xml",
    );
    assert.equal(core.sniffImageType(new TextEncoder().encode("<html>login</html>")), null);

    // End to end: an <img> beside the report, an SVG <image> in a subfolder (a space in its
    // name), an <img> by srcset alone, and one from the web.
    const png = Buffer.from(PNG_4X2, "base64");
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    const build = (dir: string, body: string, files: Record<string, Uint8Array | string>) => {
      mkdirSync(join(dir, "sub dir"), { recursive: true });
      for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
      writeFileSync(
        join(dir, "member_0_report.html"),
        sample.replace(/<\/body>/i, () => `${body}</body>`),
      );
      return () => runAsync([MAIN, dir, join(dir, "out", "c.pdf")], {});
    };
    await withFakeJsr(
      (req, res) => {
        if (req.url === "/web.png") {
          res.writeHead(200, { "content-type": "image/png" });
          res.end(png);
        } else {
          res.writeHead(404);
          res.end();
        }
      },
      async (base) => {
        const dir = join(work, "task18-links");
        const r = await build(
          dir,
          `<p><img src="fig.png" style="width:40px"></p>` +
            `<svg viewBox="0 0 100 50" width="200" height="100"><rect x="0" y="0" width="10" height="10" fill="#333333"/><image x="20" y="10" width="40" height="20" preserveAspectRatio="none" href="sub%20dir/fig%20b.png"/></svg>` +
            `<p><img srcset="fig.png 2x" style="width:40px"></p><p><img src="${base}/web.png" style="width:40px"></p>`,
          { "fig.png": png, "sub dir/fig b.png": png },
        )();
        assert.equal(r.code, 0, tail(r.out));
        has(r.out, /links: {4}3 linked image\(s\) embedded \(1 from the web\)/);
        //   the sample's own, three <img>s and the <image>, each identical to what was fetched
        has(r.out, /images: {3}5 of 5 identical to their sources, pixel for pixel/, /PASS/);

        // One that cannot be had stops the build, named: missing, not an image, a 404.
        const bad = join(work, "task18-links-bad");
        const b = await build(
          bad,
          `<img src="gone.png"><img src="page.png"><img src="${base}/missing.png">`,
          { "page.png": "<html>login</html>" },
        )();
        assert.equal(b.code, 1, tail(b.out));
        has(
          b.out,
          /ERROR: a linked image could not be embedded/,
          /"gone\.png" -- /,
          /"page\.png" -- not an image \(18 bytes\)/,
          /missing\.png" -- HTTP 404/,
        );
        assert.ok(!existsSync(join(bad, "out", "c.pdf")), "no PDF");
      },
    );
  },
);

test(
  "class B, task 18 item 5: each image drawn as its source, pixel for pixel",
  { timeout: TIMEOUT },
  () => {
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    // The sample's own image swapped for another, styled or not.
    const build = (what: string, mime: string, b64: string, style = "") => {
      const dir = join(work, `task18-5-${what.replace(/\W+/g, "-")}`);
      mkdirSync(dir, { recursive: true });
      const html = sample.replace(
        /(<img\b[^>]*\ssrc\s*=\s*["'])data:image\/png;base64,[^"']+(["'])/i,
        (_m, a: string, b: string) =>
          `${a}data:${mime};base64,${b64}${b}${style ? ` style="${style}"` : ""}`,
      );
      writeFileSync(join(dir, "member_0_report.html"), html);
      return run([MAIN, dir, join(dir, "out", "c.pdf")]);
    };
    // 1. Every format the check decodes, in its awkward forms, is drawn as its source and PASSES.
    for (const [what, mime, b64] of IMAGE_FORMATS) {
      const r = build(what, mime, b64);
      assert.equal(r.code, 0, `${what}:\n${tail(r.out)}`);
      has(r.out, /images: {3}1 of 1 identical to their sources, pixel for pixel/);
    }
    //    An SVG image is drawn as paths, and checked as a drawing (task 18 8c) -- its URI read to
    //    its own closing quote, though it holds the other kind (`xmlns='…'`).
    const svgDir = join(work, "task18-8c-svg-image");
    mkdirSync(svgDir, { recursive: true });
    const svgImage =
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='30'%3E" +
      "%3Crect width='40' height='30' fill='%23c03020'/%3E%3C/svg%3E";
    writeFileSync(
      join(svgDir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `<img src="${svgImage}"></body>`),
    );
    const asSvg = run([MAIN, svgDir, join(svgDir, "out", "c.pdf")]);
    assert.equal(asSvg.code, 0, tail(asSvg.out));
    has(asSvg.out, /images: {3}2 of 2 identical to their sources/);
    // 2. An image drawn otherwise than its source FAILS: a filter turns the figure grey.
    const grey = build(
      "drawn grey",
      IMAGE_FORMATS[0][1],
      IMAGE_FORMATS[0][2],
      "filter:grayscale(1)",
    );
    assert.equal(grey.code, 1, tail(grey.out));
    has(grey.out, /member_0_report\.html: image 1 is not its source's/);
    // 3. An image that does not decode is refused by name, never passed: a WebP cut short.
    const cut = Buffer.from(WEBP, "base64").subarray(0, 600).toString("base64");
    const webp = build("webp cut", "image/webp", cut);
    assert.equal(webp.code, 1, tail(webp.out));
    has(webp.out, /image 1 is not its source's -- image\/webp does not decode/);
  },
);

test("class B, task 18 item 4: text read against what is behind it", { timeout: TIMEOUT }, () => {
  // White text on a dark band, and on a dark image, is readable: against the white page alone it
  // FAILED a correct page. Each must PASS.
  const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
  for (const [what, plant] of [
    ["white on a dark band", `<p style="background:#003366;color:#ffffff">Zorblaxian 4471</p>`],
    [
      "white on a dark circle",
      `<div style="width:160px;height:160px;border-radius:50%;background:#111111;color:#ffffff;display:flex;align-items:center;justify-content:center">Zorblaxian 4471</div>`,
    ],
    [
      "white on a black image",
      `<div style="position:relative;width:300px;height:40px"><img src="data:image/png;base64,${BLACK_PNG}" style="display:block;width:300px;height:40px"><span style="position:absolute;left:4px;top:8px;color:#ffffff">Zorblaxian 4471</span></div>`,
    ],
  ]) {
    const dir = join(work, `task18-4-${what.replace(/\W+/g, "-")}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "member_0_report.html"),
      sample.replace(/<\/body>/i, () => `${plant}</body>`),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, `${what}:\n${tail(r.out)}`);
    has(r.out, /PASS/);
  }
});

test("class B, task 18 item 3: a token wrapped across lines", { timeout: TIMEOUT }, async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const heading = "MEMBER # 1 DESIGN REPORT";
  const src = (body: string) => `<html><body><h2>${heading}</h2>${body}</body></html>`;
  // The soft break the CLI writes at a wrap within one element (built from its code point).
  const soft = String.fromCharCode(0x2028);
  const missing = (body: string, pdf: string) => {
    const r = core.compareEachReport([src(body)], [`${heading}\n${pdf.split("|").join(soft)}`])
      .reports[0];
    return [...r.missingWords, ...r.missingNumbers];
  };
  // 1. A wrap inside a number or a word joins it, where the source has it whole.
  assert.deepEqual(missing("<p>LC3 77.531234</p>", "LC3|77.5|312|34"), []);
  assert.deepEqual(missing("<p>Axial load</p>", "Ax|ial|load"), []);
  // 2. ...nowhere else: a wrap at a space keeps its two tokens, and a changed piece is missing.
  assert.deepEqual(missing("<p>values 12 5</p>", "values|12|5"), []);
  assert.ok(
    missing("<p>LC3 77.531234</p>", "LC3|77.5|312|35").includes("77.531234"),
    "a changed piece passed",
  );

  // 3. End to end: Chrome wraps a narrow `break-all` cell inside its number and its word.
  const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
  const dir = join(work, "task18-3-break-all");
  mkdirSync(dir, { recursive: true });
  const cell = `<div style="width:2.2em;word-break:break-all">Zorblaxian 77.531234</div>`;
  writeFileSync(join(dir, "member_0_report.html"), sample.replace(/<\/body>/i, `${cell}</body>`));
  const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
  assert.equal(r.code, 0, tail(r.out));
  has(r.out, /PASS/);
});

test(
  "class B, task 18 item 2: a row's cells pair on the page Chrome prints",
  { timeout: TIMEOUT },
  () => {
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    const dir = join(work, "task18-2-cells");
    mkdirSync(dir, { recursive: true });
    const row =
      "<table><tr><td>Zorblax span</td><td>4471.25</td><td>mm</td><td>NG</td></tr></table>";
    writeFileSync(join(dir, "member_0_report.html"), sample.replace(/<\/body>/i, `${row}</body>`));
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    has(r.out, /PASS/);
  },
);

test(
  "class B, task 18 item 7: each report is its own source's, in reading order",
  { timeout: TIMEOUT },
  async () => {
    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    // 1. Two reports exchanged, every token of each still on the other's pages (the member numbers
    //    are values elsewhere): paired by position, both passed.
    const a = "<html><body><h2>MEMBER # 1 DESIGN REPORT</h2><p>1 2</p></body></html>";
    const b = "<html><body><h2>MEMBER # 2 DESIGN REPORT</h2><p>1 2</p></body></html>";
    const swapped = core.compareEachReport(
      [a, b],
      ["MEMBER #2 DESIGN REPORT 1 2", "MEMBER #1 DESIGN REPORT 1 2"],
    );
    assert.equal(swapped.checked, false, "exchanged reports were checked as each other's");
    assert.match(swapped.reason, /exchanged or out of order/);
    assert.equal(
      core.compareEachReport([a, b], ["MEMBER #1 DESIGN REPORT 1 2", "MEMBER #2 DESIGN REPORT 1 2"])
        .checked,
      true,
    );

    // 2. End to end: member_2 before member_10, as a reader counts, and the build agrees.
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    const dir = join(work, "task18-7-order");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "member_10_report.html"), sample);
    writeFileSync(
      join(dir, "member_2_report.html"),
      sample.replace("MEMBER #1 DESIGN", () => "MEMBER #3 DESIGN"),
    );
    const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
    assert.equal(r.code, 0, tail(r.out));
    assert.doesNotMatch(r.out, /out of reading order|exchanged/);
  },
);

test(
  "class B, task 18 item 1: the maths config, resolved or refused",
  { timeout: TIMEOUT },
  async () => {
    const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
    const opens = (head: string) =>
      core
        .parseDelimiters(`<html><head>${head}</head><body></body></html>`)
        .map((d: { open: string }) => d.open);

    // 1. A variable holding the array is read (it fell back to the defaults, and `@@` was prose).
    assert.ok(
      opens(
        `<script>var D = [['@@','@@']]; MathJax = {tex2jax: {inlineMath: D}};</script>`,
      ).includes("@@"),
      "a variable's delimiters were not read",
    );
    //    ...from an earlier script too, and the last assignment wins.
    assert.deepEqual(
      opens(
        `<script>var D = [['%%','%%']]; D = [['@@','@@']];</script><script>MathJax = {tex2jax: {inlineMath: D}};</script>`,
      ),
      ["@@"],
    );
    // 2. Anything only running the script could tell is refused, never guessed.
    for (const value of ["makeDelims()", "D", "D.concat(E)"]) {
      const head = `<script>${value === "D" ? "var D = f();" : ""} MathJax = {tex2jax: {inlineMath: ${value}}};</script>`;
      assert.throws(
        () => opens(head),
        /cannot read its maths delimiters/,
        `inlineMath: ${value} was guessed`,
      );
    }

    // 3. End to end, on a committed sample.
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    const build = (what: string, html: string) => {
      const dir = join(work, `task18-1-${what}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "member_0_report.html"), html);
      return run([MAIN, dir, join(dir, "out", "c.pdf")]);
    };
    //    The sample's own config through a variable, plus a delimiter of its own: baked, and PASS.
    const viaVariable = sample
      .replace(/inlineMath:\s*\[/, "inlineMath: DI, inlineUnused: [")
      // The sample's own inline pairs, and one of its own (a function: `$'` in a replacement
      // STRING is "the text after the match").
      .replace(
        "MathJax.Hub.Config(",
        () =>
          "var DI = [['$','$'], ['\\\\(','\\\\)'], ['[mathin]','[mathin]'], ['@@','@@']]; MathJax.Hub.Config(",
      )
      .replace(/<\/body>/i, "<p>@@x_{1} = 4471@@</p></body>");
    const ok = build("variable", viaVariable);
    assert.equal(ok.code, 0, tail(ok.out));
    has(ok.out, /PASS/);
    //    A config only running it could tell: refused by name, nothing written.
    const refused = build(
      "unreadable",
      sample.replace(/inlineMath:\s*\[/, "inlineMath: makeDelims(), inlineUnused: ["),
    );
    assert.equal(refused.code, 1, tail(refused.out));
    has(
      refused.out,
      /Cannot tell which maths delimiters/,
      /member_0_report\.html: cannot read its maths delimiters/,
    );
    //    The verifier reads the delimiters itself: a pair printed as prose fails, even where the bake
    //    (rightly, as a browser) applied none -- here a config inside <noscript>.
    const printed = build(
      "printed",
      sample
        .replace(
          /<\/head>/i,
          "<noscript><script>MathJax.Hub.Config({tex2jax:{inlineMath:[['@@','@@']]}})</script></noscript></head>",
        )
        .replace(/<\/body>/i, "<p>@@x = 4471@@</p></body>"),
    );
    assert.equal(printed.code, 1, tail(printed.out));
    has(
      printed.out,
      /maths printed as prose, its delimiters shown -- member_0_report\.html: @@\.\.@@/,
    );
  },
);

test(
  "class B: what the PDF draws -- invisible and white text, cut images, cut diagrams",
  { timeout: TIMEOUT },
  () => {
    // Built from a committed sample with one thing planted; each must FAIL, for its own reason.
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"), "utf8");
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    for (const [what, plant, failure] of [
      [
        "transparent text",
        `<p style="color:transparent">Zorblaxian 4471</p>`,
        /text drawn invisibly/,
      ],
      ["white text", `<p style="color:#fff">Zorblaxian 4471</p>`, /text drawn in white/],
      // Iteration 2: faint is invisible (the group's alpha multiplied in), near-white is white,
      // and an image drawn but clipped away, or drawn too small to see, is not seen.
      ["faint text", `<p style="opacity:0.02">Zorblaxian 4471</p>`, /text drawn invisibly/],
      ["near-white text", `<p style="color:#fefefe">Zorblaxian 4471</p>`, /text drawn in white/],
      // Re-check 2: light grey is as unreadable on the white page, and so is text too small.
      ["light grey text", `<p style="color:#eeeeee">Zorblaxian 4471</p>`, /too faint to read/],
      // Task 18 item 4: against what is behind it, and under what is drawn over it.
      [
        "grey on grey",
        `<p style="background:#888888;color:#777777">Zorblaxian 4471</p>`,
        /too faint to read against its background/,
      ],
      [
        "a covered value",
        `<div style="position:relative">Zorblaxian 4471<div style="position:absolute;left:0;top:0;width:100%;height:100%;background:#ffffff"></div></div>`,
        /text covered by a box or image drawn over it/,
      ],
      // Group 8a: a curved shape is a cover and a background as a rectangle is.
      [
        "a rounded box over a value",
        `<div style="position:relative">Zorblaxian 4471<div style="position:absolute;left:0;top:0;width:100%;height:100%;border-radius:12px;background:#ffffff"></div></div>`,
        /text covered by a box or image drawn over it/,
      ],
      [
        "dark on a dark circle",
        `<div style="width:160px;height:160px;border-radius:50%;background:#111111;color:#000000;display:flex;align-items:center;justify-content:center">Zorblaxian 4471</div>`,
        /too faint to read against its background/,
      ],
      [
        "black on a black image",
        `<div style="position:relative;width:300px;height:40px"><img src="data:image/png;base64,${BLACK_PNG}" style="display:block;width:300px;height:40px"><span style="position:absolute;left:4px;top:8px;color:#000000">Zorblaxian 4471</span></div>`,
        /too faint to read against its background/,
      ],
      ["tiny text", `<p style="font-size:0.3px">Zorblaxian 4471</p>`, /text too small to read/],
      [
        "scaled-away text",
        `<div style="transform:scale(0.01)">Zorblaxian 4471</div>`,
        /text too small to read/,
      ],
      [
        "a clipped image",
        `<div style="height:4px;overflow:hidden"><img style="display:block;width:200px;height:200px" src="data:image/png;base64,${png}"></div>`,
        /an image drawn but not seen/,
      ],
      [
        "a tiny image",
        `<img style="width:1px;height:1px" src="data:image/png;base64,${png}">`,
        /an image drawn but not seen/,
      ],
      // The totals agree (one image hidden, one painted twice), so only where it is drawn shows it.
      [
        "a cut image, totals agreeing",
        `<img style="display:none" src="data:image/png;base64,${png}"><img style="display:block;width:200px;height:1600px" src="data:image/png;base64,${png}">`,
        /an image was cut by a page break/,
      ],
      // A second diagram title with no caption after it, on the page of the real diagram.
      ["a diagram title with no caption", `<p>Displacements z-axis</p>`, /diagram cut on page/],
    ] as const) {
      const dir = join(work, `classB-${what.replace(/\W+/g, "-")}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "member_0_report.html"),
        what.startsWith("a diagram")
          ? sample.replace(/(Position\s*along\s*member[\s\S]*?<\/svg>)/i, `$1${plant}`)
          : sample.replace(/<\/body>/i, `${plant}</body>`),
      );
      const r = run([MAIN, dir, join(dir, "out", "c.pdf")]);
      assert.equal(r.code, 1, `${what}:\n${tail(r.out)}`);
      has(r.out, failure);
    }
  },
);

test("review 5, group A: the cascade the source had, kept", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const cfg = `<script>MathJax={tex2jax:{inlineMath:[['[mathin]','[mathin]']]}}</script>`;
  const doc = (body: string, head = "", bodyTag = "<body>") =>
    `<html><head>${cfg}${head}</head>${bodyTag}${body}</body></html>`;
  const both = (src: string) => {
    core.resetBakeState();
    return {
      body: flat(core.bakeBody(src, "r0-")),
      style: flat(core.bakeStyle(src, ".rs0", "r0-")),
    };
  };

  // 1. A root compound mapped onto the wrapper keeps its weight: `body .x` outweighs a later
  //    `.x`, as in the source (it became `.rs0 .x`, equal, and the later rule won). `:where()` and
  //    `*` weighed nothing, and still do.
  const sel = (css: string) => flat(core.scopeCss(css, ".rs0", "r0-"));
  assert.equal(sel("body .x{a:1}"), ".rs0:is(s3d-w, *) .x {a:1}");
  assert.equal(sel(":root .x{a:1}"), ".rs0:is(.s3d-w, *) .x {a:1}");
  assert.equal(sel(":where(body) .x{a:1}"), ".rs0 .x {a:1}");
  assert.equal(sel("* > .x{a:1}"), ".rs0 * > .x, .rs0 > .x {a:1}");
  const main = both(
    doc(`<p class="x">t</p>`, "<style>body#main .x{display:none}</style>", `<body id="main">`),
  );
  assert.match(
    main.style,
    /\.rs0:is\(#s3d-w, \*\):is\(s3d-w, \*\) \.x \{display:none\}/,
    "body#main lost its id",
  );

  // 2. A rival weighing one type through `:is()` / `:not()` competes with a hoist.
  for (const rival of [":is(text)", ":not(rect)"]) {
    const r = both(
      doc(
        `<svg><style>text{display:none}</style><text>SECRET 66.6</text></svg>`,
        `<style>${rival}{display:inline}</style>`,
      ),
    );
    assert.doesNotMatch(r.body, /display="none"/, `hoisted under ${rival}`);
    assert.match(r.style, /\.rs0 text \{display:none\}/);
  }

  // 3. A diagram holding <foreignObject> is not hoisted: its HTML takes no presentation attribute.
  const fo = both(
    doc(
      `<svg><style>span{display:none}</style><foreignObject><span>HIDDEN 21.5</span></foreignObject></svg>`,
    ),
  );
  assert.doesNotMatch(fo.body, /<span display=/, "hoisted onto HTML in <foreignObject>");
  assert.match(fo.style, /\.rs0 span \{display:none\}/);

  // 4. A sheet before the <head> tag applies, as the parser puts it in the head.
  core.resetBakeState();
  const early = flat(
    core.bakeStyle(
      `<html><style>.x{display:none}</style><head>${cfg}</head><body><p class="x">t</p></body></html>`,
      ".rs0",
      "r0-",
    ),
  );
  assert.match(early, /\.rs0 \.x \{display:none\}/, "a sheet before <head> was dropped");

  // 5. A top-level `:scope` is the root.
  assert.equal(sel(":scope .hide{display:none}"), ".rs0:is(.s3d-w, *) .hide {display:none}");

  // 6. The reveal gate does not open an `!important` hide, which the script could not beat.
  const gate = "<script>$('#report').css('visibility','visible')</script>";
  core.resetBakeState();
  const important = core.bakeStyle(
    doc("", `<style>#report{visibility:hidden !important}</style>${gate}`),
    ".rs0",
    "r0-",
  );
  assert.match(important, /visibility:hidden !important/, "an !important hide was opened");

  // 7. `\unicode` handed to an alias marks its font cache too: the next report's `\unicode` refused.
  assert.deepEqual(
    unicodeFailures(["\\let\\U\\unicode \\U[Courier]{x41}", "\\unicode{x41}"]),
    [0, 1],
    "drawn in an aliased \\unicode's font",
  );

  // 8. An `@layer` statement before the gated rule leaves the gate able to open.
  core.resetBakeState();
  const layered = core.bakeStyle(
    doc("", `<style>@layer base, comp; #report{visibility:hidden}</style>${gate}`),
    ".rs0",
    "r0-",
  );
  assert.match(layered, /visibility: visible/, "an @layer statement kept the gate shut");

  // 9. A <style> inside <template> or <textarea> is no sheet; the textarea keeps its text.
  const inert = both(
    doc(
      `<template><style>p{display:none}</style></template><textarea><style>.k{a:1}</style></textarea><p>Value 12.5</p>`,
    ),
  );
  assert.doesNotMatch(inert.style, /display:none|\.k/, "an inert <style> was applied");
  assert.match(
    inert.body,
    /<textarea><style>\.k\{a:1\}<\/style><\/textarea>/,
    "the textarea lost its text",
  );

  // 10. A diagram's sheet decodes as the parser does, legacy `&gt` (no ";") and `&NewLine;` included.
  const decoded = both(
    doc(
      `<svg><style>.p &gt .lbl{display:none}&NewLine;</style><g class="p"><text class="lbl">HIDDEN 31.4</text></g></svg>`,
    ),
  );
  assert.match(
    decoded.style,
    /\.rs0 \.p > \.lbl \{display:none\}/,
    "a legacy entity left undecoded",
  );
});

test("review 4, groups A and B: the next template's constructs bake as a browser draws them", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const cfg = `<script>MathJax={tex2jax:{inlineMath:[['[mathin]','[mathin]']]}}</script>`;
  const doc = (body: string, head = "") =>
    `<html><head>${cfg}${head}</head><body>${body}</body></html>`;
  const both = (src: string) => {
    core.resetBakeState();
    return {
      body: flat(core.bakeBody(src, "r0-")),
      style: flat(core.bakeStyle(src, ".rs0", "r0-")),
    };
  };

  // 1. A diagram's sheet read as SVG parses it: CDATA is a wrapper, <!-- --> a comment, markup refused.
  const cdata = both(
    doc(
      `<svg><style><![CDATA[ .lbl{display:none} ]]></style><text class="lbl">HIDDEN 2468</text></svg>`,
    ),
  );
  assert.match(cdata.style, /\.rs0 \.lbl \{display:none\}/, "a CDATA-wrapped rule was lost");
  assert.doesNotMatch(cdata.style, /CDATA/);
  const commented = both(
    doc(`<svg><style><!-- text{display:none} --></style><text>Shown 1357</text></svg>`),
  );
  assert.doesNotMatch(
    commented.body + commented.style,
    /display(?:="|\s*:\s*)none/,
    "a commented rule came alive",
  );
  assert.throws(
    () => both(doc(`<svg><style>.a{fill:red}<b>x</b></style><text class="a">t</text></svg>`)),
    /holds markup/,
  );

  // 2. Cascade layers: the statement form kept, every name the report's own.
  const layered = both(
    doc(
      `<p class="n">DRAFT 888</p>`,
      "<style>@layer show, hide; @layer hide{.n{display:none}} @layer show{.n{display:block}}</style>",
    ),
  );
  assert.match(
    layered.style,
    /^@layer r0-show, r0-hide; @layer r0-hide \{ \.rs0 \.n \{display:none\} \} @layer r0-show \{/,
    "the layer order was lost, or a name left page-wide",
  );
  //    ...and a page-wide name two reports define differently is named.
  core.resetBakeState();
  core.bakeStyle(
    doc("", "<style>@font-face{font-family:X;src:url(a.woff)}</style>"),
    ".rs0",
    "r0-",
  );
  core.bakeStyle(
    doc("", "<style>@font-face{font-family:'X';src:url(b.woff)}</style>"),
    ".rs1",
    "r1-",
  );
  assert.ok(
    [...core.bakeWarnings].some((w: string) => /two reports define @font-face x/.test(w)),
    "a clashing @font-face family went unnamed",
  );

  // 3. mathtools' definitions and settings do not reach the next report.
  const later = doc("<p>[mathin]\\phi M_n = 12.5, a := b[mathin]</p>");
  for (const earlier of ["\\DeclarePairedDelimiter\\phi{(}{)}", "\\mathtoolsset{centercolon}"]) {
    core.resetBakeState();
    const alone: string = core.bakeBody(later, "r1-");
    core.resetBakeState();
    core.bakeBody(doc(`<p>[mathin]${earlier} y[mathin]</p>`), "r0-");
    assert.equal(core.bakeBody(later, "r1-"), alone, `${earlier} changed the next report`);
  }
  //    `\unicode`'s cache cannot be reset: after an earlier report's `\unicode[…]`, refused. In a
  //    fresh process -- the cache lives as long as the process, so another test's would count.
  assert.deepEqual(
    unicodeFailures(["\\unicode{x42}", "\\unicode[arial]{x41}", "\\unicode{x41}"]),
    [0, 0, 1],
    "a first \\unicode refused, or one drawn in an earlier report's \\unicode font",
  );

  // 4. Another diagram's MOVED sheet competes with a hoist, as it applies page-wide.
  const rivals = both(
    doc(
      `<svg><style>.x{fill:red} text{display:inline}</style><rect class="x"/></svg>` +
        `<svg><style>text{display:none}</style><text>SECRET 555</text></svg>`,
    ),
  );
  assert.doesNotMatch(rivals.body, /display="none"/, "hoisted under a moved rival");
  assert.match(rivals.style, /\.rs0 text \{display:inline\}.*\.rs0 text \{display:none\}/);

  // 5. Content a report put inside <head> is drawn -- baked AND expected; a <title> is neither.
  for (const src of [
    `<html><head><title>Heading T</title><div>Note seventy 77 kN</div></head><body><p>x</p></body></html>`,
    `<html><head><title>Heading T</title>Note seventy 77 kN<body><p>x</p></body></html>`,
  ]) {
    core.resetBakeState();
    assert.match(core.bakeBody(src, "r0-"), /Note seventy 77 kN/, "head content was dropped");
    const t = core.extractSourceTokens([src]);
    assert.ok(t.numbers.has("77") && t.words.has("seventy"), "and not expected");
    assert.ok(!t.words.has("heading"), "the <title> was expected");
  }
  const plain = `<html><head><meta charset="utf-8"><title>T</title><link rel="x"></head><body><p>x</p></body></html>`;
  core.resetBakeState();
  assert.equal(flat(core.bakeBody(plain, "r0-")), "<p>x</p>", "an ordinary head was drawn");

  // 6. The page root inside :where()/:is(), or reached through `*`, maps onto the wrapper.
  const sel = (css: string) => flat(core.scopeCss(css, ".rs0", "r0-"));
  assert.equal(sel(":where(body) .draft{display:none}"), ".rs0 .draft {display:none}");
  // (`:is()` weighs its argument, a type: kept since review 5.)
  assert.equal(
    sel(":is(html, body) > .draft{display:none}"),
    ".rs0:is(s3d-w, *) > .draft {display:none}",
  );
  assert.equal(sel("* > .draft{display:none}"), ".rs0 * > .draft, .rs0 > .draft {display:none}");

  // 7. An unclosed <svg> holding a sheet is refused, by name -- not an internal error.
  assert.throws(
    () => both(doc(`<svg><style>.a{fill:red}</style><text class="a">t</text>`)),
    /never closed/,
  );

  // 8. (The folder build's `.htm` refusal is in the CLI test below.) A marked `.html` in a zip
  //    is a report, not the tool's own PDF.
  const marked = await core.readZipReports(
    testZip([
      { name: "member_1_report.html", data: new TextEncoder().encode(doc("<p>a</p>")), method: 0 },
      {
        name: "member_2_report.html",
        data: new TextEncoder().encode(doc("<p>b</p>")),
        method: 0,
        comment: "added by s3d-reportcompiler (verified)",
      },
    ]),
    "pack.pdf",
  );
  assert.equal(marked.reports.length, 2, "a marked report was taken for the old PDF");
  assert.equal(marked.own, null);

  // 9. The verifier expects what a definition prints at its uses, and no setting's argument.
  const tokens = (s: string) => core.extractSourceTokens([doc(s)]);
  const defined = tokens(
    "[mathin]\\newcommand{\\Mn}{512.3\\,\\text{kip}}\\def\\Vn#1{77.9 #1}\\Mn[mathin]",
  );
  assert.ok(
    defined.numbers.has("512.3") && defined.numbers.has("77.9"),
    "a macro's value unchecked",
  );
  assert.ok(!defined.numbers.has("1"), "a #1 parameter was expected");
  for (const s of [
    "\\unicode[.8,0][arial]{x41}",
    "\\newtagform{brackets}[\\textbf]{[}{]}\\usetagform{brackets}",
    "\\Newextarrow{\\xr}{5,10}{0x21C0}",
    "\\DeclarePairedDelimiter\\abs{\\lvert}{\\rvert}\\mathtoolsset{centercolon}",
  ]) {
    const t = tokens(`[mathin]${s}[mathin]`);
    assert.deepEqual([...t.numbers, ...t.words], [], `${s}: a setting was expected`);
  }
  //    An environment's settings are not expected; its content is (a single letter counts since
  //    re-check 3 group A).
  const multlined = tokens("[mathin]\\begin{multlined}[t][10cm] a \\end{multlined}[mathin]");
  assert.deepEqual(
    [...multlined.numbers, ...multlined.words],
    ["a"],
    "multlined: a setting expected",
  );
});

test(
  "a SkyCiv zip: the verified PDF is added to it, the reports untouched; a re-run replaces it",
  { timeout: TIMEOUT },
  () => {
    const dir = join(work, "zip-pass");
    mkdirSync(dir, { recursive: true });
    const zipPath = join(dir, "pack.zip");
    const samples = filesOf(SAMPLES);
    // Half the entries with data descriptors and one stored, as other zip tools write them.
    writeFileSync(
      zipPath,
      testZip(
        samples.map((s, i) => ({ ...s, descriptor: i % 2 === 1, method: i === 0 ? 0 : 8 })),
        { comment: "kept" },
      ),
    );
    const r = run([MAIN, zipPath]);
    assert.equal(r.code, 0, tail(r.out));
    has(
      r.out,
      /zip:\s+pack\.zip, 13 report entries/,
      /per-report: 13\/13 reports/,
      /PASS: every source word/,
      /Added pack\.pdf to .*pack\.zip/,
    );
    const after = readFileSync(zipPath);
    const entries = testUnzip(after);
    assert.equal(entries.size, 14);
    for (const s of samples) {
      assert.ok(Buffer.from(entries.get(s.name) ?? []).equals(Buffer.from(s.data)), s.name);
    }
    const pdf = entries.get("pack.pdf");
    assert.ok(pdf && Buffer.from(pdf.subarray(0, 5)).toString() === "%PDF-", "no PDF in the zip");
    assert.equal(after.subarray(after.length - 4).toString(), "kept", "the comment was lost");
    // Beside the zip: the baked HTML, and no loose or unverified PDF, and no partial zip.
    assert.deepEqual(readdirSync(dir).sort(), ["pack.html", "pack.zip"]);

    const again = run([MAIN, zipPath, "--no-keep-html"]);
    assert.equal(again.code, 0, tail(again.out));
    has(
      again.out,
      /pack\.pdf from an earlier run \(it will be replaced\)/,
      /replacing pack\.pdf, from an earlier run/,
    );
    assert.equal(testUnzip(readFileSync(zipPath)).size, 14, "the PDF was added twice");
    assert.deepEqual(readdirSync(dir), ["pack.zip"]);
  },
);

test("a zip whose build FAILS is left byte-identical", { timeout: TIMEOUT }, () => {
  const src = control("control-hidden-content", join(work, "zip-fail-src"));
  const dir = join(work, "zip-fail");
  mkdirSync(dir, { recursive: true });
  const zipPath = join(dir, "pack.zip");
  const bytes = testZip(filesOf(src));
  writeFileSync(zipPath, bytes);
  const r = run([MAIN, zipPath]);
  assert.equal(r.code, 1, tail(r.out));
  has(r.out, /VERIFICATION FAILED/, /The zip is unchanged/);
  assert.ok(readFileSync(zipPath).equals(Buffer.from(bytes)), "a failed build changed the zip");
});

test("a zip that is not a flat set of reports is refused, unchanged, naming why", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const page = new TextEncoder().encode("<html><body>MEMBER 1 DESIGN REPORT</body></html>");
  const ok: TestEntry = { name: "member_1_report.html", data: page };
  const cases: [string, Uint8Array, RegExp][] = [
    [
      "a folder",
      testZip([ok, { name: "sub/", data: new Uint8Array(0), method: 0 }]),
      /is a folder/,
    ],
    ["a nested report", testZip([ok, { name: "sub/b.html", data: page }]), /inside a folder/],
    [
      "a non-report",
      testZip([ok, { name: "notes.txt", data: page }]),
      /"notes\.txt" is not a report/,
    ],
    ["a case twin", testZip([ok, { name: "MEMBER_1_report.html", data: page }]), /same name/],
    ["encryption", testZip([{ ...ok, flags: 1 }]), /is encrypted/],
    ["another method", testZip([{ ...ok, method: 12 }]), /compression method 12/],
    ["a bad CRC", testZip([{ ...ok, crc: 1 }]), /fails its CRC check/],
    ["a bad CRC, stored", testZip([{ ...ok, method: 0, crc: 1 }]), /fails its CRC check/],
    [
      "a code-page name",
      testZip([{ ...ok, name: new Uint8Array([0x63, 0xe9, 0x2e, 0x68, 0x74, 0x6d, 0x6c]) }]),
      /not in UTF-8/,
    ],
    ["bytes no entry claims", testZip([ok], { gap: true }), /belong to no entry/],
    [
      "a stub before the zip",
      new Uint8Array([...new TextEncoder().encode("MZ stub"), ...testZip([ok])]),
      /not where the end record puts it|no local header/,
    ],
    [
      "a descriptor that disagrees",
      (() => {
        const z = testZip([{ ...ok, descriptor: true }]);
        const at = Buffer.from(z).indexOf(Buffer.from([0x50, 0x4b, 0x07, 0x08]));
        z[at + 8] ^= 1; // its compressed size
        return z;
      })(),
      /data descriptor disagrees/,
    ],
    ["zip64", testZip([ok], { zip64: true }), /zip64/],
    ["a truncated file", testZip([ok]).subarray(0, 60), /no end-of-archive record|damaged/],
    ["not a zip", new TextEncoder().encode("<html></html>"), /too short|no end-of-archive/],
  ];
  for (const [what, zip, reason] of cases) {
    await assert.rejects(core.readZipReports(zip, "pack.pdf"), reason, what);
  }
  // Damaged deflate data under a right size and CRC: refused as damage, not unpacked as garbage.
  const broken = testZip([ok]);
  broken[30 + "member_1_report.html".length] ^= 0xff;
  await assert.rejects(core.readZipReports(broken, "pack.pdf"), /damaged|CRC|size/, "bad deflate");
  // The real shape reads, and the PDF an earlier run added is found by its MARK (the entry
  // comment), not its name: in a zip renamed since, too. An unmarked file of the PDF's name is
  // the user's, and refused rather than replaced.
  const mark = "added by s3d-reportcompiler (verified)";
  const fine = await core.readZipReports(
    testZip([ok, { name: "Pack.PDF", data: page, method: 0, comment: mark }]),
    "pack.pdf",
  );
  assert.equal(fine.reports.length, 1);
  assert.equal(fine.own, "Pack.PDF");
  const renamed = await core.readZipReports(
    testZip([ok, { name: "pack.pdf", data: page, method: 0, comment: mark }]),
    "job.pdf",
  );
  assert.equal(renamed.own, "pack.pdf", "a renamed zip's own PDF was not recognised");
  await assert.rejects(
    core.readZipReports(testZip([ok, { name: "pack.pdf", data: page, method: 0 }]), "pack.pdf"),
    /not a PDF this tool added/,
  );

  // Through the CLI: one refusal end to end, and the argument rules. None may touch the zip.
  const dir = join(work, "zip-refuse");
  mkdirSync(dir, { recursive: true });
  const zipPath = join(dir, "pack.zip");
  const bad = testZip([ok, { name: "notes.txt", data: page }]);
  writeFileSync(zipPath, bad);
  const refusals: [string[], RegExp][] = [
    [[MAIN, zipPath], /"notes\.txt" is not a report[\s\S]*Nothing was changed/],
    [[MAIN, zipPath, join(dir, "out.pdf")], /A zip takes no output argument/],
    [[MAIN, zipPath, "--no-verify"], /--no-verify cannot be used with a zip/],
    [[MAIN, join(dir, "absent.zip")], /No such zip file/],
  ];
  for (const [args, reason] of refusals) {
    const r = run(args);
    assert.equal(r.code, 1, tail(r.out));
    has(r.out, reason);
    // "None may touch the zip" -- now asserted: it was only said (2026-11-06, review 2).
    assert.ok(readFileSync(zipPath).equals(Buffer.from(bad)), `${args.join(" ")} changed the zip`);
    assert.deepEqual(readdirSync(dir), ["pack.zip"], `${args.join(" ")} left a file beside it`);
  }
  writeFileSync(zipPath, testZip([ok]));
  writeFileSync(join(dir, "pack.html"), "<p>the user's own file</p>");
  const mine = run([MAIN, zipPath]);
  assert.equal(mine.code, 1, tail(mine.out));
  has(mine.out, /A file the build would overwrite is already there/);
  assert.equal(readFileSync(join(dir, "pack.html"), "utf8"), "<p>the user's own file</p>");
  assert.deepEqual(readdirSync(dir).sort(), ["pack.html", "pack.zip"]);
});

test(
  "review 2, group B: no user file is replaced, and every outcome is said as it is",
  { timeout: TIMEOUT },
  () => {
    const dir = join(work, "group-b");
    mkdirSync(join(dir, "site"), { recursive: true });

    // A folder build's output must be a .pdf: `reports pack.zip` deleted the zip before the build.
    writeFileSync(join(dir, "pack.zip"), "a user's zip");
    const intoZip = run([MAIN, SAMPLES, join(dir, "pack.zip")]);
    assert.equal(intoZip.code, 1, tail(intoZip.out));
    has(intoZip.out, /The output must be a \.pdf file/, /give the zip as the ONLY argument/);
    assert.equal(
      readFileSync(join(dir, "pack.zip"), "utf8"),
      "a user's zip",
      "the zip was touched",
    );

    // A user's HTML file under the baked HTML's name is not replaced (nor deleted with
    // --no-keep-html): `reports site/index.pdf` overwrote site/index.html.
    writeFileSync(join(dir, "site", "index.html"), "<p>the user's page</p>");
    for (const extra of [[], ["--no-keep-html"]]) {
      const r = run([MAIN, SAMPLES, join(dir, "site", "index.pdf"), ...extra]);
      assert.equal(r.code, 1, tail(r.out));
      has(r.out, /A file the build would overwrite is already there/);
      hasNot(r.out, /Compiling/);
      assert.equal(readFileSync(join(dir, "site", "index.html"), "utf8"), "<p>the user's page</p>");
    }

    // A zip update that fails after a PASS: the zip is unchanged, the verified PDF is kept under ONE
    // fixed name (not the zip's own, where a stale copy outlived later builds), and the next good
    // run removes it. The failure here: a folder where the partial zip must be written.
    const zdir = join(dir, "zip");
    mkdirSync(join(zdir, "pack.zip.partial"), { recursive: true });
    const zipPath = join(zdir, "pack.zip");
    const original = testZip(filesOf(SAMPLES));
    writeFileSync(zipPath, original);
    const failed = run([MAIN, zipPath]);
    assert.equal(failed.code, 1, tail(failed.out));
    has(failed.out, /The PDF PASSED, but it was NOT added to the zip/, /The zip is unchanged/);
    hasNot(failed.out, /WAS replaced/);
    assert.ok(
      readFileSync(zipPath).equals(Buffer.from(original)),
      "a failed update changed the zip",
    );
    assert.ok(existsSync(join(zdir, "pack.verified.pdf")), "the verified PDF was not kept");
    assert.ok(!existsSync(join(zdir, "pack.pdf")), "kept under the zip's own name");
    rmSync(join(zdir, "pack.zip.partial"), { recursive: true });
    const good = run([MAIN, zipPath]);
    assert.equal(good.code, 0, tail(good.out));
    assert.ok(!existsSync(join(zdir, "pack.verified.pdf")), "a superseded verified PDF was left");

    // A zip renamed after its PDF was added can be rebuilt: its PDF is found by its mark.
    const jobZip = join(zdir, "job.zip");
    writeFileSync(jobZip, readFileSync(zipPath));
    const rebuilt = run([MAIN, jobZip, "--no-keep-html"]);
    assert.equal(rebuilt.code, 0, tail(rebuilt.out));
    has(rebuilt.out, /pack\.pdf from an earlier run/, /Added job\.pdf .*replacing pack\.pdf/);
    const names = [...testUnzip(readFileSync(jobZip)).keys()];
    assert.equal(names.length, 14);
    assert.ok(names.includes("job.pdf") && !names.includes("pack.pdf"), names.join(", "));

    // A refusal before the render says that a PDF already at the output name is an earlier build's.
    const ctl = control("control-unknown-delimiter", join(dir, "ctl"));
    const pdf = join(ctl, "out", "c.pdf");
    mkdirSync(join(ctl, "out"), { recursive: true });
    writeFileSync(pdf, "%PDF- an earlier build");
    const refused = run([MAIN, ctl, pdf]);
    assert.equal(refused.code, 1, tail(refused.out));
    has(refused.out, /is from an earlier build\. It was not replaced/, /does NOT reflect/);
    assert.equal(readFileSync(pdf, "utf8"), "%PDF- an earlier build");
  },
);

test("the zip update is checked independently: any change but the PDF is caught", async () => {
  const core = await import(pathToFileURL(join(ROOT, "src", "report_core.ts")).href);
  const samples = filesOf(SAMPLES).slice(0, 3);
  const original = testZip(samples, { comment: "c" });
  const pdf = new TextEncoder().encode("%PDF-1.7 test\n");
  const updated: Uint8Array = core.zipWithFile(original, "pack.pdf", pdf, new Date(2026, 10, 6));
  assert.deepEqual(await core.checkZipUpdate(original, updated, "pack.pdf", pdf), []);
  // The independent reader agrees: the same reports, byte for byte, and the PDF.
  const read = testUnzip(updated);
  for (const s of samples)
    assert.ok(Buffer.from(read.get(s.name) ?? []).equals(Buffer.from(s.data)));
  assert.ok(Buffer.from(read.get("pack.pdf") ?? []).equals(Buffer.from(pdf)));

  // Tampering anywhere is a failure: a report's bytes, the PDF's, the comment, a dropped entry.
  const flip = (at: number) => {
    const z = updated.slice();
    z[at] ^= 0xff;
    return z;
  };
  const firstData = 30 + samples[0].name.length + 5;
  const pdfAt = Buffer.from(updated).indexOf("%PDF-1.7");
  for (const [what, z, file] of [
    ["a report byte", flip(firstData), pdf],
    ["a PDF byte", flip(pdfAt + 3), pdf],
    ["another PDF", updated, new TextEncoder().encode("%PDF-1.7 other\n")],
    ["the comment", flip(updated.length - 1), pdf],
    [
      "an entry dropped",
      core.zipWithFile(testZip(samples.slice(1), { comment: "c" }), "pack.pdf", pdf, new Date()),
      pdf,
    ],
  ] as [string, Uint8Array, Uint8Array][]) {
    const failures = await core.checkZipUpdate(original, z, "pack.pdf", file);
    assert.ok(failures.length > 0, `${what} was not caught`);
  }
  // Replacing: a second update holds one PDF, the new one.
  const pdf2 = new TextEncoder().encode("%PDF-1.7 second\n");
  const twice: Uint8Array = core.zipWithFile(updated, "PACK.pdf", pdf2, new Date());
  assert.deepEqual(await core.checkZipUpdate(updated, twice, "PACK.pdf", pdf2), []);
  assert.equal(testUnzip(twice).size, 4);

  // The test's own reader can fail: a duplicate name, and a local header that disagrees with the
  // central directory (review 2: a Map hid the first, the second was never compared).
  const one = { name: "a.html", data: new TextEncoder().encode("<p>a</p>") };
  assert.throws(() => testUnzip(testZip([one, one])), /appears twice/);
  const skew = testZip([one]);
  skew[14] ^= 1; // the local header's CRC
  assert.throws(() => testUnzip(skew), /local header field 14/);
});

test(
  "review 3, group B: no stale verified PDF, no lenient read, no hang",
  { timeout: TIMEOUT },
  async () => {
    // 1. A zip build removes an earlier run's <zip>.verified.pdf BEFORE the render, as the folder
    //    build removes its old PDF: afterwards it survived a later build without a word. Proved on
    //    a build that fails after that point (a Chrome timeout), so nothing new takes the name.
    const dir = join(work, "zip-stale");
    mkdirSync(dir, { recursive: true });
    const zipPath = join(dir, "pack.zip");
    writeFileSync(zipPath, testZip(filesOf(SAMPLES).slice(0, 2)));
    const stale = join(dir, "pack.verified.pdf");
    writeFileSync(stale, "%PDF-1.7 an earlier run's");
    const timedOut = run([MAIN, zipPath], { env: { ...process.env, S3D_CHROME_TIMEOUT_MS: "1" } });
    assert.equal(timedOut.code, 1, tail(timedOut.out));
    has(timedOut.out, /did not finish within/);
    assert.ok(!existsSync(stale), "an earlier verified PDF outlived the build");
    //    ...said as it goes (review 4: deleted without a word), and one that cannot go is refused
    //    in its own terms -- Chrome never writes it, so "Chrome could not write the new one" was
    //    wrong for it.
    has(timedOut.out, /removed:\s+\S*pack\.verified\.pdf\s+\(an earlier build's PDF/);
    if (process.platform === "win32" || process.getuid?.() !== 0) {
      writeFileSync(stale, "%PDF-1.7 an earlier run's");
      const release = await lockAgainstRemoval(stale);
      try {
        const locked = run([MAIN, zipPath], {
          env: { ...process.env, S3D_CHROME_TIMEOUT_MS: "1" },
        });
        assert.equal(locked.code, 1, tail(locked.out));
        has(locked.out, /Could not remove the previous PDF/, /kept it beside the zip/);
        hasNot(locked.out, /Chrome could not write the new one|did not finish within/);
      } finally {
        await release();
      }
    } else {
      // Said, not silent (review 5): as root a read-only folder cannot stop the removal.
      console.log("  (the locked <zip>.verified.pdf case skipped: running as root)");
    }

    // 2. A folder report that is not UTF-8 is refused, named -- not decoded to U+FFFD on both sides.
    const latin = join(work, "latin1");
    mkdirSync(latin, { recursive: true });
    const sample = readFileSync(join(SAMPLES, "member_0_report.html"));
    const i = sample.indexOf("Member");
    assert.ok(i > 0, "the sample has no 'Member' to re-encode");
    writeFileSync(
      join(latin, "member_0_report.html"),
      Buffer.concat([sample.subarray(0, i + 1), Buffer.from([0xe9]), sample.subarray(i + 2)]),
    );
    const refused = build(latin);
    assert.equal(refused.code, 1, tail(refused.out));
    has(refused.out, /member_0_report\.html: is not valid UTF-8/);
    assert.ok(!existsSync(refused.html), "a refused build baked anything");

    // 3. Contradictory flags are refused, not settled silently.
    const both = run([MAIN, latin, join(latin, "o.pdf"), "--keep-html", "--no-keep-html"]);
    assert.equal(both.code, 1);
    has(both.out, /contradict/);

    // 4. runWithTimeout settles on the process's exit when a helper keeps its stderr open: it used
    //    to wait as long as the helper lived, and then report a timeout for an exit 0.
    const rt = await import(pathToFileURL(join(ROOT, "src", "report_runtime.ts")).href);
    const parent = join(work, "holds-stderr.mjs");
    const pidFile = join(work, "helper.pid");
    writeFileSync(
      parent,
      `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs";\n` +
        `const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], ` +
        `{ stdio: ["ignore", "ignore", "inherit"], detached: true });\n` +
        `writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); c.unref(); process.exit(0);\n`,
    );
    const t0 = Date.now();
    const r = await rt.runWithTimeout(process.execPath, [parent], 20_000);
    const took = Date.now() - t0;
    try {
      process.kill(Number(readFileSync(pidFile, "utf8")));
    } catch {
      // already gone
    }
    assert.deepEqual([r.code, r.timedOut], [0, false], "an exit 0 reported as a timeout");
    assert.ok(took < 10_000, `waited ${took} ms on a pipe the process no longer held`);
  },
);

test("the header gate: every source names its owner and licence, and a missing one is caught (H49)", async () => {
  const gate = await import(pathToFileURL(join(ROOT, "scripts", "check-headers.ts")).href);
  assert.deepEqual(gate.checkHeaders(ROOT).problems, []);
  const dir = join(work, "headers");
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "tests", "HTMLFilesToBeCompiled"), { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q", dir]).status, 0, "git init");
  const [owner, mit] = gate.headerOf("src/a.ts");
  const put = (f: string, text: string) => writeFileSync(join(dir, f), text);
  put("src/good.ts", `#!/usr/bin/env bun\n${owner}\n${mit}\nexport {};\n`);
  assert.deepEqual(gate.checkHeaders(dir), { read: 1, problems: [] });
  // Each bad file alone, untracked: no lines, one line, another owner, the lines not on top; the
  // file ported in part from libwebp under MIT alone; a page; a sample no note describes.
  const bad: [string, string][] = [
    ["src/none.ts", "export {};\n"],
    ["src/one.ts", `${owner}\nexport {};\n`],
    ["src/other.ts", `${owner.replace("Jon Marcum", "Someone Else")}\n${mit}\n`],
    ["src/late.ts", `export {};\n${owner}\n${mit}\n`],
    ["src/report_webp.ts", `${owner}\n${mit}\n`],
    ["tests/page.html", "<!DOCTYPE html>\n<html></html>\n"],
    ["tests/HTMLFilesToBeCompiled/member_0_report.html", "<html></html>\n"],
  ];
  for (const [f, text] of bad) {
    put(f, text);
    const { problems } = gate.checkHeaders(dir);
    assert.equal(problems.length, 1, `${f}: ${problems.join("; ") || "not caught"}`);
    assert.ok(problems[0].startsWith(`${f}: `), problems[0]);
    rmSync(join(dir, f));
  }
  // --fix puts the lines under a `#!` line and a doctype, and only there.
  put("src/fix.ts", "#!/usr/bin/env bun\nexport {};\n");
  put("tests/fix.html", "<!DOCTYPE html>\n<html></html>\n");
  gate.checkHeaders(dir, true);
  assert.deepEqual(gate.checkHeaders(dir).problems, []);
  assert.equal(
    readFileSync(join(dir, "src", "fix.ts"), "utf8"),
    `#!/usr/bin/env bun\n${owner}\n${mit}\nexport {};\n`,
  );
});

test("private paths stay ignored by git", () => {
  // Client data, transcripts, build output, and the workspace's private memory folder. cmem/local/
  // was missing: `/local/` covers the top-level folder only, and the workspace rules put machine
  // facts in cmem/local/ (2026-11-06).
  for (const path of [
    "local/HTMLFilesToBeCompiled/member_0_report.html",
    "cmem/local/environment.md",
    "cmem/local/transcript/session-transcript.md",
    // Open review findings never reach GitHub (workspace review standard, H37 (b), 2026-11-19).
    "cmem/review-issues.md",
    "cmem/transcript/session-transcript.md",
    "CompiledPDF/combined_report.pdf",
    "tests/CompiledPDF/combined_report.html",
    "local/CompiledPDF/combined_report.pdf",
    ".mathjax-fonts/MathJax_Main-Regular.woff",
    "dist/package.json",
    // A zip build writes beside the zip, anywhere (review 2, group C).
    "pack.zip",
    "pack.html",
    "pack.verified.pdf",
    "pack.unverified.pdf",
    "pack.zip.partial",
    "reports/Job-41.zip",
    "reports/Job-41.html",
    "tests/pack.html",
  ]) {
    const r = spawnSync("git", ["check-ignore", "-q", "--no-index", path], { cwd: ROOT });
    assert.equal(r.status, 0, `${path} is NOT ignored by git`);
  }
  // ...and the committed samples are not.
  const s = spawnSync(
    "git",
    ["check-ignore", "-q", "--no-index", "tests/HTMLFilesToBeCompiled/member_0_report.html"],
    { cwd: ROOT },
  );
  assert.equal(s.status, 1, "the committed samples are ignored");
});

test("the privacy gate refuses real paths, addresses and a tracked issues file (H37 (b))", async () => {
  const gate = await import(pathToFileURL(join(ROOT, "scripts", "check-privacy.ts")).href);
  // Built at run time, so this file itself carries no path or address for the gate to find.
  const bs = "\\";
  const sl = "/";
  const real = [
    `C:${bs}Users${bs}alicesmith${bs}repo`,
    `D:${bs}${bs}Programs${bs}${bs}clientjob${bs}${bs}x`,
    `${sl}mnt${sl}c${sl}Users${sl}alicesmith${sl}repo`,
    `${sl}home${sl}bobjones${sl}work`,
    `${sl}Users${sl}bobjones${sl}Desktop${sl}x`,
    `carol.real${"@"}realmail.com`,
  ];
  for (const line of real) {
    // At least once: a WSL home path is both a /mnt path and a /Users path.
    assert.ok(
      gate.findLeaks("t", line).length >= 1,
      `not refused: ${line.replace(/[a-z]{4,}/g, "…")}`,
    );
  }
  // Placeholders and this repo's invented identities name no machine.
  const fine = [
    `C:${bs}Users${bs}<user>${bs}x`,
    `c:${bs}${bs}Users${bs}${bs}...`,
    `D:${bs}Programs${bs}…`,
    `C:${bs}Users${bs}me${bs}Downloads${bs}pack.zip`,
    `/home/runner/work/x`,
    `kestrel.brumby${"@"}brumby-mail.org`,
    `noreply${"@"}anthropic.com`,
  ];
  for (const line of fine) assert.deepEqual(gate.findLeaks("t", line), [], `refused: ${line}`);
  assert.deepEqual(
    gate.privateFilesTracked(["cmem/review-issues.md", "cmem/STATE.md", "local/x.html"]),
    ["cmem/review-issues.md", "local/x.html"],
  );
  // The tree as it stands passes.
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "check-privacy.ts")], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
});

test("the review gate reads one record, and only bump and memory files may follow it (H37 (d))", async () => {
  const g = await import(pathToFileURL(join(ROOT, "scripts", "review-gate.ts")).href);
  const sha = "0123456789abcdef0123456789abcdef01234567";
  assert.deepEqual(g.reviewedCommit(`x\nReview complete: ${sha}\n`), { commit: sha });
  assert.deepEqual(g.reviewedCommit(`﻿Review complete: ${sha}\r\n`), { commit: sha }, "BOM, CRLF");
  assert.deepEqual(g.reviewedCommit("Review complete: 0123abc"), { commit: "0123abc" });
  for (const [text, why] of [
    ["nothing here", /no "Review complete:" line/],
    ["Review complete: none", /no review is complete/],
    ["Review complete:", /no review is complete/],
    [`Review complete: ${sha}\nReview complete: ${sha}`, /more than one/],
    ["Review complete: HEAD", /"Review complete: HEAD" is not a commit id/],
    ["Review complete: 0123ab", /is not a commit id/],
  ] as const) {
    const r = g.reviewedCommit(text);
    assert.ok(
      "refusal" in r && why.test(r.refusal),
      `${JSON.stringify(text)}: ${JSON.stringify(r)}`,
    );
  }
  assert.deepEqual(
    g.unreviewedFiles([
      "jsr.json",
      "package.json",
      "src/report_core.ts",
      "npm-dist.sha256",
      "cmem/STATE.md",
      "cmem/archive/x.md",
      "cmem/review-issues.md",
      "src/report_render.ts",
      "main.ts",
      ".github/workflows/publish.yml",
    ]),
    ["cmem/review-issues.md", "src/report_render.ts", "main.ts", ".github/workflows/publish.yml"],
  );
});

// ── the release scripts against a fake JSR ───────────────────────────────────
//
// Both scripts take the JSR API's base URL from S3D_JSR_API (a test hook, unset in real use),
// so every verdict can be driven from here. The server runs in THIS process, so the script must
// be spawned asynchronously -- spawnSync would block the event loop the server answers on.

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/** Serve `handler` on 127.0.0.1 for the duration of `fn`. */
async function withFakeJsr<T>(handler: Handler, fn: (base: string) => Promise<T>): Promise<T> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
}

/** `run`, without blocking this process. */
function runAsync(
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv },
): Promise<Result> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd: opts.cwd ?? ROOT, env: opts.env });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("error", (e) => (out += e.message));
    p.on("close", (code) => resolve({ code, out }));
  });
}

const json =
  (body: unknown, status = 200): Handler =>
  (_req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

test("verify-release: every verdict, from a fake JSR", { timeout: TIMEOUT }, async () => {
  const VR = join(ROOT, "scripts", "verify-release.ts");
  const cases: Array<[string, Handler, number, RegExp]> = [
    ["attested", json({ rekorLogId: "77" }), 0, /published AND attested\.\s+Rekor log ID: 77/],
    [
      "attested, yanked",
      json({ rekorLogId: "77", yanked: true }),
      3,
      /YANKED on JSR \(it was attested, Rekor 77\)/,
    ],
    // Provenance first: a yank must not hide that it was never attested.
    [
      "unattested, yanked",
      json({ rekorLogId: null, yanked: true }),
      1,
      /NO provenance attestation \(and is now YANKED\)/,
    ],
    ["unattested", json({ rekorLogId: null }), 1, /NO provenance attestation\./],
    ["404", json({}, 404), 2, /9\.9\.9 is not on JSR\./],
    [
      "503",
      json({}, 503),
      2,
      /Could not ask JSR whether 9\.9\.9 is published: HTTP 503\.\s+This is not a verdict/,
    ],
    // Never answers: bounded by the timeout instead of hanging the release.
    ["stalled", () => {}, 2, /Could not ask JSR whether 9\.9\.9 is published: \w*Timeout/i],
  ];
  for (const [label, handler, code, pattern] of cases) {
    const r = await withFakeJsr(handler, (base) =>
      runAsync([VR, "9.9.9"], {
        env: { ...process.env, S3D_JSR_API: base, S3D_JSR_TIMEOUT_MS: "500" },
      }),
    );
    assert.equal(r.code, code, `${label}:\n${r.out}`);
    assert.match(r.out, pattern, `${label}:\n${r.out}`);
  }

  // --wait retries a "could not tell" and then reports the real verdict.
  let hits = 0;
  const flaky: Handler = (req, res) =>
    (++hits <= 2 ? json({}, 503) : json({ rekorLogId: "78" }))(req, res);
  const r = await withFakeJsr(flaky, (base) =>
    runAsync([VR, "9.9.9", "--wait"], {
      env: { ...process.env, S3D_JSR_API: base, S3D_JSR_TIMEOUT_MS: "500", S3D_JSR_RETRY_MS: "20" },
    }),
  );
  assert.equal(r.code, 0, r.out);
  has(r.out, /could not ask JSR \(1\/60\): HTTP 503 — retrying/, /Rekor log ID: 78/);
  assert.equal(hits, 3);
});

test("verify-release: arguments, the provenance grace, and npm", { timeout: TIMEOUT }, async () => {
  const VR = join(ROOT, "scripts", "verify-release.ts");
  const fast = { S3D_JSR_TIMEOUT_MS: "500", S3D_JSR_RETRY_MS: "20" };

  // A mistyped flag is a usage error (64), not a silent single look.
  for (const args of [["9.9.9", "--wiat"], ["9.9.9", "1.0.0"], ["v9.9.9"]]) {
    const u = await runAsync([VR, ...args], { env: process.env });
    assert.equal(u.code, 64, `${args.join(" ")}:\n${u.out}`);
    has(u.out, /usage: verify-release\.ts/);
  }

  // deno publish shows the version before it attaches provenance: under --wait, a record with no
  // rekorLogId is looked at again before it is called unattested.
  let hits = 0;
  const late: Handler = (req, res) =>
    (++hits <= 2 ? json({ rekorLogId: null }) : json({ rekorLogId: "79" }))(req, res);
  const g = await withFakeJsr(late, (base) =>
    runAsync([VR, "9.9.9", "--wait"], { env: { ...process.env, ...fast, S3D_JSR_API: base } }),
  );
  assert.equal(g.code, 0, g.out);
  has(g.out, /no provenance record yet \(1\/8\)/, /Rekor log ID: 79/);
  // ...and one that never gets one is still called unattested, after the grace.
  const never = await withFakeJsr(json({ rekorLogId: null }), (base) =>
    runAsync([VR, "9.9.9", "--wait"], { env: { ...process.env, ...fast, S3D_JSR_API: base } }),
  );
  assert.equal(never.code, 1, never.out);
  has(never.out, /no provenance record yet \(8\/8\)/, /NO provenance attestation/);

  // --npm: JSR attested, then npm. The release passes it; it used to ask JSR alone.
  const npmCases: Array<[string, Handler, number, RegExp]> = [
    [
      "with provenance",
      json({ version: "9.9.9", dist: { attestations: { provenance: { predicateType: "x" } } } }),
      0,
      /9\.9\.9 is on npm WITH provenance/,
    ],
    ["without", json({ version: "9.9.9", dist: {} }), 4, /on npm with NO provenance/],
    ["404", json({}, 404), 4, /attested on JSR but NOT on npm/],
    ["503", json({}, 503), 4, /Could not ask npm whether 9\.9\.9 is published: HTTP 503/],
    ["another version", json({ version: "1.0.0" }), 4, /without this version's record/],
  ];
  for (const [label, handler, code, pattern] of npmCases) {
    const n = await withFakeJsr(json({ rekorLogId: "80" }), (jsr) =>
      withFakeJsr(handler, (npm) =>
        runAsync([VR, "9.9.9", "--npm"], {
          env: { ...process.env, ...fast, S3D_JSR_API: jsr, S3D_NPM_API: npm },
        }),
      ),
    );
    assert.equal(n.code, code, `npm ${label}:\n${n.out}`);
    has(n.out, /S3D_NPM_API is set/, pattern);
  }
  // npm is never asked about a version JSR did not attest.
  let npmAsked = false;
  const u = await withFakeJsr(json({ rekorLogId: null }), (jsr) =>
    withFakeJsr(
      (req, res) => {
        npmAsked = true;
        json({}, 404)(req, res);
      },
      (npm) =>
        runAsync([VR, "9.9.9", "--npm"], {
          env: { ...process.env, ...fast, S3D_JSR_API: jsr, S3D_NPM_API: npm },
        }),
    ),
  );
  assert.equal(u.code, 1, u.out);
  assert.equal(npmAsked, false, "npm was asked about an unattested version");
  // The npm hook is fenced like JSR's. A fake JSR answers "attested" first, so the npm lookup is
  // actually reached: without it this case asked the REAL JSR about 9.9.9, stopped at "not on
  // JSR" (exit 2) and passed on "non-zero" without ever touching the fence.
  const away = await withFakeJsr(json({ rekorLogId: "81" }), (jsr) =>
    runAsync([VR, "9.9.9", "--npm"], {
      env: {
        ...process.env,
        ...fast,
        S3D_JSR_API: jsr,
        S3D_NPM_API: "https://npm.example.invalid",
      },
    }),
  );
  assert.notEqual(away.code, 0, away.out);
  has(
    away.out,
    /Rekor log ID: 81/,
    /S3D_NPM_API=https:\/\/npm\.example\.invalid is not a loopback/,
  );

  // --github (review 3, 2026-11-07): the GitHub release is publish.yml's last step, and nothing
  // asked for it. Asked only once both registries pass; fenced like the others.
  // npm's record names the commit it was published from (`gitHead`, review 5): A unless a case says.
  const npmFrom = (gitHead?: string) =>
    json({
      version: "9.9.9",
      ...(gitHead === undefined ? {} : { gitHead }),
      dist: { attestations: { provenance: { predicateType: "x" } } },
    });
  // A fake GitHub by path: the release, the tag's commit, release/<tag>'s commit (review 4: the
  // release must be of the commit JSR got). Up to 1.3.0 a release/<tag> branch recorded that
  // commit; from the D1 order on (H33, 2026-11-10) CI's own tag does, and no branch is written.
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  const github =
    (release: number, tagSha: string, branchSha: string): Handler =>
    (req, res) => {
      const url = req.url ?? "";
      const [status, body] = /\/releases\/tags\//.test(url)
        ? [release, { tag_name: "v9.9.9" }]
        : /\/commits\/release\//.test(url)
          ? branchSha
            ? [200, { sha: branchSha }]
            : [404, {}]
          : /\/commits\//.test(url)
            ? tagSha
              ? [200, { sha: tagSha }]
              : [404, {}]
            : [404, {}];
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
  const ghCases: Array<[string, Handler, number, RegExp, string?]> = [
    [
      "exists",
      github(200, A, A),
      0,
      /the GitHub release v9\.9\.9 exists, at the commit JSR got .*, and npm's copy is of it/,
      A,
    ],
    ["another commit", github(200, A, B), 5, /the release is of another commit/, A],
    [
      "CI's tag, no branch",
      github(200, A, ""),
      0,
      /the GitHub release v9\.9\.9 exists, at the commit JSR got \(a{12}\), and npm's copy is of it/,
      A,
    ],
    ["no branch, npm from another", github(200, A, ""), 5, /JSR got a+ \(v9\.9\.9\)/, B],
    ["no tag", github(200, "", ""), 5, /the tag v9\.9\.9 names no commit/, A],
    ["npm from another", github(200, A, A), 5, /npm's 9\.9\.9 is from b+, but JSR got a+/, B],
    ["npm records none", github(200, A, A), 5, /npm records no commit for 9\.9\.9/],
    ["missing", json({}, 404), 5, /NO GitHub release v9\.9\.9/, A],
    [
      "503",
      json({}, 503),
      5,
      /Could not ask GitHub whether the release v9\.9\.9 exists: HTTP 503/,
      A,
    ],
  ];
  for (const [label, handler, code, pattern, gitHead] of ghCases) {
    const r = await withFakeJsr(json({ rekorLogId: "82" }), (jsr) =>
      withFakeJsr(npmFrom(gitHead), (npm) =>
        withFakeJsr(handler, (github) =>
          runAsync([VR, "9.9.9", "--npm", "--github"], {
            env: {
              ...process.env,
              ...fast,
              S3D_JSR_API: jsr,
              S3D_NPM_API: npm,
              S3D_GITHUB_API: github,
            },
          }),
        ),
      ),
    );
    assert.equal(r.code, code, `github ${label}:\n${r.out}`);
    has(r.out, /S3D_GITHUB_API is set/, pattern);
  }
  const ghAway = await withFakeJsr(json({ rekorLogId: "83" }), (jsr) =>
    runAsync([VR, "9.9.9", "--github"], {
      env: {
        ...process.env,
        ...fast,
        S3D_JSR_API: jsr,
        S3D_GITHUB_API: "https://github-api.example.invalid",
      },
    }),
  );
  assert.notEqual(ghAway.code, 0, ghAway.out);
  has(ghAway.out, /S3D_GITHUB_API=https:\/\/github-api\.example\.invalid is not a loopback/);
});

/**
 * A throwaway release set-up (workspace letter H33, 2026-11-10): a bare `origin` cloned from this
 * repository, a working clone of it on `main` tracking `origin/main`, this tree's scripts committed
 * and pushed as the setup, then the bump commit `bun run bump` would make (`bump to v9.9.9`, the
 * three version files). `bun run release` refuses or pushes against that scratch origin only.
 * `edit` changes the clone before the bump commit is made (and may make it itself).
 */
function releaseClone(
  name: string,
  opts: { version?: string; bump?: (dir: string) => void } = {},
): { dir: string; origin: string; setup: string } {
  const dir = join(work, name);
  const origin = join(work, `${name}-origin.git`);
  const git = (...a: string[]) => {
    const g = spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
    assert.equal(g.status, 0, `git ${a.join(" ")}:\n${g.stderr}`);
    return g.stdout.trim();
  };
  assert.equal(spawnSync("git", ["clone", "-q", "--bare", ROOT, origin]).status, 0, "bare clone");
  assert.equal(spawnSync("git", ["clone", "-q", origin, dir]).status, 0, "clone failed");
  git("config", "user.name", "test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  // Whatever branch, or detached PR head, this checkout is on: the clone's main is ROOT's HEAD.
  git("checkout", "-q", "-B", "main");
  // The release under test is the working tree's, not the last commit's: every script, since
  // they import one another (publish.ts → jsr-api.ts, compat.ts).
  for (const f of readdirSync(join(ROOT, "scripts")).filter((n) => n.endsWith(".ts"))) {
    writeFileSync(join(dir, "scripts", f), readFileSync(join(ROOT, "scripts", f)));
  }
  // And this tree's .gitignore: it ignores cmem/review-issues.md, the review record below.
  writeFileSync(join(dir, ".gitignore"), readFileSync(join(ROOT, ".gitignore")));
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "release test setup");
  git("push", "-q", "--force", "origin", "main");
  git("branch", "-q", "-u", "origin/main");
  const setup = git("rev-parse", "HEAD");
  // The review set is complete at the setup (H37 (d)): the release's later guards are reachable.
  writeFileSync(join(dir, "cmem", "review-issues.md"), `# issues\n\nReview complete: ${setup}\n`);
  if (opts.bump) opts.bump(dir);
  else bumpTo(dir, opts.version ?? "9.9.9");
  return { dir, origin, setup };
}

/**
 * What `bun run bump` commits: the three version lines and the npm package's digest (a stand-in:
 * no test here reaches the gate that rebuilds the package), under `bump to v<version>`.
 */
function bumpTo(
  dir: string,
  version: string,
  files = ["jsr.json", "package.json", "src/report_core.ts", "npm-dist.sha256"],
) {
  if (files.includes("npm-dist.sha256")) {
    writeFileSync(join(dir, "npm-dist.sha256"), `${"0".repeat(64)}\n`);
    spawnSync("git", ["-C", dir, "add", "npm-dist.sha256"]);
  }
  const edit = (f: string, re: RegExp, to: string) => {
    const p = join(dir, f);
    const text = readFileSync(p, "utf8");
    const next = text.replace(re, to);
    assert.notEqual(next, text, `could not set ${f} to ${version}`);
    writeFileSync(p, next);
  };
  if (files.includes("jsr.json")) edit("jsr.json", /"version": "[^"]*"/, `"version": "${version}"`);
  if (files.includes("package.json"))
    edit("package.json", /"version": "[^"]*"/, `"version": "${version}"`);
  if (files.includes("src/report_core.ts"))
    edit(
      "src/report_core.ts",
      /export const VERSION = "[^"]*";/,
      `export const VERSION = "${version}";`,
    );
  const c = spawnSync(
    "git",
    ["-C", dir, "commit", "-q", "-m", `bump to v${version}`, "--", ...files],
    {
      encoding: "utf8",
    },
  );
  assert.equal(c.status, 0, c.stderr);
}

const headOf = (dir: string) =>
  spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();

/** origin's main, read as the release reads it back. */
const originMain = (origin: string) =>
  spawnSync("git", ["--git-dir", origin, "rev-parse", "refs/heads/main"], {
    encoding: "utf8",
  }).stdout.trim();

const originTags = (origin: string) =>
  spawnSync("git", ["--git-dir", origin, "tag", "--list"], { encoding: "utf8" }).stdout;

test(
  "release: an unknown argument is refused before anything is done",
  { timeout: TIMEOUT },
  async () => {
    const { dir, origin, setup } = releaseClone("release-unknown-arg");
    const r = await runAsync([join(dir, "scripts", "publish.ts"), "--no-wiat"], { cwd: dir });
    assert.equal(r.code, 64, r.out);
    has(r.out, /Unknown argument\(s\): --no-wiat/);
    assert.equal(originMain(origin), setup, "something was pushed");
  },
);

test(
  "H33: the release pushes main only, and only the one bump commit -- every guard refuses",
  { timeout: TIMEOUT },
  async () => {
    // Each case: a fresh set-up, a change, the refusal; origin's main never moves and no tag is
    // ever made, local or remote. No registry is needed: every one refuses before the lookups.
    const cases: Array<
      [
        string,
        (dir: string, origin: string) => void,
        RegExp,
        Partial<Parameters<typeof releaseClone>[1]>?,
      ]
    > = [
      [
        "an untracked file",
        (dir) => writeFileSync(join(dir, "stray.txt"), "x"),
        /The tree is not clean — these would NOT be in v9\.9\.9:[\s\S]*stray\.txt/,
      ],
      [
        "a staged change",
        (dir) => {
          writeFileSync(
            join(dir, "README.md"),
            `${readFileSync(join(dir, "README.md"), "utf8")}\nx\n`,
          );
          spawnSync("git", ["-C", dir, "add", "README.md"]);
        },
        /The tree is not clean[\s\S]*README\.md/,
      ],
      [
        "another branch",
        (dir) => {
          spawnSync("git", ["-C", dir, "checkout", "-q", "-b", "feature"]);
          spawnSync("git", ["-C", dir, "branch", "-q", "-u", "origin/main"]);
        },
        /Only main is released; HEAD is on "feature"/,
      ],
      [
        "a detached HEAD",
        (dir) => spawnSync("git", ["-C", dir, "checkout", "-q", "--detach"]),
        /HEAD is detached/,
      ],
      [
        "no upstream",
        (dir) => spawnSync("git", ["-C", dir, "branch", "-q", "--unset-upstream"]),
        /main must track origin\/main to be released; it tracks nothing/,
      ],
      [
        "no bump commit",
        (dir) => spawnSync("git", ["-C", dir, "reset", "-q", "--hard", "origin/main"]),
        /main is already origin\/main: there is no bump commit to push/,
      ],
      [
        "a second commit on top",
        (dir) => spawnSync("git", ["-C", dir, "commit", "-q", "--allow-empty", "-m", "more"]),
        /main must be origin\/main plus ONE commit, the bump; it is 2 ahead and 0 behind/,
      ],
      [
        "behind origin",
        (dir, origin) => {
          // Someone else pushed meanwhile: origin has a commit the bump does not sit on.
          const other = `${dir}-other`;
          // main by name: origin's default branch is whatever ROOT had checked out when it was
          // cloned, and from another branch the push below was a non-fast-forward, refused
          // quietly, so origin never moved (found running the suite on a trial branch, 2026-11-11).
          const cloned = spawnSync("git", ["clone", "-q", "-b", "main", origin, other]);
          assert.equal(cloned.status, 0, "clone of origin's main");
          spawnSync("git", [
            "-C",
            other,
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.invalid",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "elsewhere",
          ]);
          const pushed = spawnSync("git", ["-C", other, "push", "-q", "origin", "HEAD:main"]);
          assert.equal(pushed.status, 0, `the push from elsewhere: ${pushed.stderr}`);
        },
        /it is 1 ahead and 1 behind/,
      ],
      [
        "another subject",
        (dir) =>
          spawnSync("git", ["-C", dir, "commit", "-q", "--amend", "-m", "bump version to v9.9.9"]),
        /HEAD is "bump version to v9\.9\.9", not "bump to v9\.9\.9"/,
      ],
      [
        "another file in the bump",
        (dir) => {
          writeFileSync(
            join(dir, "README.md"),
            `${readFileSync(join(dir, "README.md"), "utf8")}\nx\n`,
          );
          spawnSync("git", [
            "-C",
            dir,
            "commit",
            "-q",
            "--amend",
            "--no-edit",
            "--",
            "README.md",
            "jsr.json",
          ]);
        },
        /"bump to v9\.9\.9" changes more than the version files:\s+README\.md/,
      ],
      [
        "another line in a version file",
        (dir) => {
          const p = join(dir, "jsr.json");
          writeFileSync(p, readFileSync(p, "utf8").replace('"license": "MIT"', '"license": "ISC"'));
          spawnSync("git", ["-C", dir, "commit", "-q", "--amend", "--no-edit", "--", "jsr.json"]);
        },
        /jsr\.json changes besides its version line[\s\S]*"license": "ISC"/,
      ],
      [
        "a local tag",
        (dir) => spawnSync("git", ["-C", dir, "tag", "v9.9.9"]),
        /A local tag v9\.9\.9 exists\. Tags are made by CI/,
      ],
      [
        "the tag on origin",
        (dir, origin) => {
          spawnSync("git", ["-C", dir, "push", "-q", origin, "HEAD:refs/tags/v9.9.9"]);
        },
        /origin already has v9\.9\.9/,
      ],
      // H37 (d): the review set is the release's first step after these guards.
      [
        "a bump without the npm digest",
        (dir) => {
          spawnSync("git", ["-C", dir, "rm", "-q", "--cached", "npm-dist.sha256"]);
          rmSync(join(dir, "npm-dist.sha256"));
          spawnSync("git", ["-C", dir, "commit", "-q", "--amend", "--no-edit"]);
        },
        /does not record the npm package's digest \(npm-dist\.sha256\)/,
      ],
      [
        "no review record",
        (dir) => rmSync(join(dir, "cmem", "review-issues.md")),
        /No cmem\/review-issues\.md: no review of this code is recorded/,
      ],
      [
        "a review not complete",
        (dir) => writeFileSync(join(dir, "cmem", "review-issues.md"), "Review complete: none\n"),
        /says no review is complete/,
      ],
      [
        "a reviewed commit not here",
        (dir) =>
          writeFileSync(
            join(dir, "cmem", "review-issues.md"),
            `Review complete: ${"ab".repeat(20)}\n`,
          ),
        /The reviewed commit abab\w+ is not in this repository/,
      ],
      [
        "code changed since the review",
        (dir) => {
          const first = spawnSync("git", ["-C", dir, "rev-list", "--max-parents=0", "HEAD"], {
            encoding: "utf8",
          }).stdout.trim();
          writeFileSync(join(dir, "cmem", "review-issues.md"), `Review complete: ${first}\n`);
        },
        // The first ten files are listed: the repository's first commit predates nearly all of it.
        /Code changed since the review \(\w+\) — the review did not read:[\s\S]*README\.md/,
      ],
    ];
    for (const [what, change, why] of cases) {
      const slug = what.replace(/\W+/g, "-");
      const { dir, origin, setup } = releaseClone(`release-guard-${slug}`);
      change(dir, origin);
      const tagsBefore = originTags(origin);
      const mainBefore = originMain(origin);
      const r = await runAsync([join(dir, "scripts", "publish.ts"), "--no-wait"], { cwd: dir });
      assert.equal(r.code, 1, `${what}:\n${r.out}`);
      has(r.out, why, /Nothing was pushed\./);
      hasNot(r.out, /pushing main|main pushed/);
      assert.equal(originMain(origin), mainBefore, `${what}: origin's main moved`);
      assert.equal(originTags(origin), tagsBefore, `${what}: a tag was pushed`);
      assert.ok(mainBefore === setup || what === "behind origin", `${what}: set-up`);
    }
    // The three version files must agree: a bump that left package.json behind.
    const { dir, origin, setup } = releaseClone("release-guard-disagree", {
      bump: (d) => bumpTo(d, "9.9.9", ["jsr.json", "src/report_core.ts", "npm-dist.sha256"]),
    });
    const r = await runAsync([join(dir, "scripts", "publish.ts"), "--no-wait"], { cwd: dir });
    assert.equal(r.code, 1, r.out);
    has(r.out, /The version files disagree: jsr\.json 9\.9\.9, package\.json 1\.\d+\.\d+/);
    assert.equal(originMain(origin), setup);
  },
);

test("H33: a registry that cannot say yes refuses the release", { timeout: TIMEOUT }, async () => {
  const fast = { S3D_JSR_TIMEOUT_MS: "2000" };
  const cases: Array<[string, Handler, Handler, RegExp]> = [
    [
      "JSR 503",
      json({}, 503),
      json({}, 404),
      /Could not ask JSR whether 9\.9\.9 is already published \(HTTP 503\)/,
    ],
    [
      "JSR has it",
      json({ version: "9.9.9", rekorLogId: "1" }),
      json({}, 404),
      /is ALREADY published on JSR/,
    ],
    [
      "npm had it",
      json({}, 404),
      json({ time: { "9.9.9": "2026-01-01" } }),
      /npm never takes a number twice/,
    ],
    [
      "npm 503",
      json({}, 404),
      json({}, 503),
      /Could not ask npm whether 9\.9\.9 can still be published/,
    ],
    // Both "free" -- from fakes. A test hook never lets a release push (only a dry run).
    [
      "both free, but fakes",
      json({}, 404),
      json({}, 404),
      /S3D_JSR_API, S3D_NPM_API\b.* is set — a release never runs against a test registry/,
    ],
  ];
  for (const [what, jsr, npm, why] of cases) {
    const { dir, origin, setup } = releaseClone(`release-registry-${what.replace(/\W+/g, "-")}`);
    const r = await withFakeJsr(jsr, (j) =>
      withFakeJsr(npm, (n) =>
        runAsync([join(dir, "scripts", "publish.ts"), "--no-wait"], {
          cwd: dir,
          env: { ...process.env, ...fast, S3D_JSR_API: j, S3D_NPM_API: n },
        }),
      ),
    );
    assert.equal(r.code, 1, `${what}:\n${r.out}`);
    has(r.out, why, /Nothing was pushed\./);
    assert.equal(originMain(origin), setup, `${what}: pushed`);
    assert.equal(originTags(origin).includes("v9.9.9"), false, `${what}: tagged`);
  }
  // A non-loopback hook is refused outright, by both scripts.
  const { dir } = releaseClone("release-registry-away");
  const away = { ...process.env, S3D_JSR_API: "https://jsr.example.invalid" };
  const r2 = await runAsync([join(dir, "scripts", "publish.ts"), "--no-wait"], {
    cwd: dir,
    env: away,
  });
  assert.equal(r2.code, 1, r2.out);
  has(r2.out, /is not a loopback address/);
  const r3 = await runAsync([join(ROOT, "scripts", "verify-release.ts"), "9.9.9"], { env: away });
  assert.notEqual(r3.code, 0, r3.out);
  has(r3.out, /is not a loopback address/);
  // A typo in a timing hook is an error, not a zero-length (or NaN) wait.
  const r4 = await runAsync([join(ROOT, "scripts", "verify-release.ts"), "9.9.9"], {
    env: { ...process.env, S3D_JSR_RETRY_MS: "abc" },
  });
  assert.notEqual(r4.code, 0, r4.out);
  has(r4.out, /S3D_JSR_RETRY_MS="abc" is not a positive number/);
});

test(
  "H33: bump takes a level, refuses a dirty tree, and commits the bump alone",
  { timeout: TIMEOUT },
  async () => {
    const { dir, setup } = releaseClone("bump-level", { bump: () => {} });
    const bump = (...a: string[]) =>
      runAsync([join(dir, "scripts", "bump.ts"), ...a], { cwd: dir });
    // No default level (U1): a bare `bun run bump` used to mean patch.
    for (const args of [[], ["pacth"], ["patch", "minor"]]) {
      const r = await bump(...args);
      assert.equal(r.code, 64, `${args.join(" ")}:\n${r.out}`);
      has(r.out, /bump: (name the level|one level)/);
    }
    // A dirty tree, an untracked file included, refuses before anything is written or gated.
    writeFileSync(join(dir, "stray.txt"), "x");
    const d = await bump("major");
    assert.equal(d.code, 1, d.out);
    has(d.out, /the tree is not clean \(untracked files count\)[\s\S]*stray\.txt/);
    hasNot(d.out, /compatibility gate|jsr\.json +→/);
    rmSync(join(dir, "stray.txt"));
    assert.equal(headOf(dir), setup);
    // A major (the gate checks the surface floor only, no renders): the three files, one commit,
    // `bump to v<next major>`, and a clean tree after it. node_modules is git-ignored.
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "junction");
    const before = JSON.parse(readFileSync(join(dir, "jsr.json"), "utf8")).version as string;
    const next = `${Number(before.split(".")[0]) + 1}.0.0`;
    const ok = await bump("major");
    assert.equal(ok.code, 0, ok.out);
    has(ok.out, new RegExp(`committed +bump to v${next.replace(/\./g, "\\.")}`));
    const git = (...a: string[]) =>
      spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" }).stdout.trim();
    assert.equal(git("log", "-1", "--pretty=%s"), `bump to v${next}`);
    assert.equal(git("rev-parse", "HEAD^"), setup);
    assert.deepEqual(
      git("diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD").split("\n").sort(),
      ["jsr.json", "npm-dist.sha256", "package.json", "src/report_core.ts"],
    );
    // The digest is the package bump built at the new version (H37 (e): CI publishes only it).
    const digest = await import(pathToFileURL(join(dir, "scripts", "npm-digest.ts")).href);
    assert.equal(
      readFileSync(join(dir, "npm-dist.sha256"), "utf8").trim(),
      digest.digestOf(join(dir, "dist")),
    );
    assert.equal(
      JSON.parse(readFileSync(join(dir, "dist", "package.json"), "utf8")).version,
      next,
      "the digest is of another version's package",
    );
    assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
  },
);

test("review 5, group D: npm's numbers, and the timing hooks, before a release", async () => {
  const api = await import(pathToFileURL(join(ROOT, "scripts", "jsr-api.ts")).href);
  // 1. npm never reuses a number, an unpublished one included: its `time` keeps every one it saw.
  const taken = (handler: Handler) =>
    withFakeJsr(handler, async (base) => {
      const before = process.env.S3D_NPM_API;
      process.env.S3D_NPM_API = base;
      try {
        return await api.lookupNpmTaken(api.NPM_NAME, "9.9.9");
      } finally {
        if (before === undefined) delete process.env.S3D_NPM_API;
        else process.env.S3D_NPM_API = before;
      }
    });
  assert.deepEqual(await taken(json({ time: { "9.9.9": "2026-01-01" } })), { taken: true });
  assert.deepEqual(await taken(json({ time: { "1.0.0": "2026-01-01" } })), { taken: false });
  assert.deepEqual(await taken(json({}, 404)), { taken: false }, "a package npm never saw");
  assert.ok("error" in (await taken(json({}, 503))), "a 503 read as an answer");
  assert.ok("error" in (await taken(json({ name: "x" }))), "a record without `time` read as one");
  // 2. The timing hooks are refused at release too: they shrank its wait to milliseconds.
  const before = { t: process.env.S3D_JSR_TIMEOUT_MS, r: process.env.S3D_JSR_RETRY_MS };
  process.env.S3D_JSR_TIMEOUT_MS = "5";
  process.env.S3D_JSR_RETRY_MS = "5";
  try {
    assert.deepEqual(
      api.testHooksSet().filter((n: string) => /TIMEOUT|RETRY/.test(n)),
      ["S3D_JSR_TIMEOUT_MS", "S3D_JSR_RETRY_MS"],
    );
  } finally {
    if (before.t === undefined) delete process.env.S3D_JSR_TIMEOUT_MS;
    else process.env.S3D_JSR_TIMEOUT_MS = before.t;
    if (before.r === undefined) delete process.env.S3D_JSR_RETRY_MS;
    else process.env.S3D_JSR_RETRY_MS = before.r;
  }
});

test("compat: a tagged version is refused unless the release says it is unpublished", () => {
  // The newest tag in this checkout is a released version: a stand-alone gate run must not
  // compare it against the tag before it and call re-releasing it "allowed".
  const tag = spawnSync("git", ["describe", "--tags", "--abbrev=0", "--match", "v*"], {
    cwd: ROOT,
    encoding: "utf8",
  }).stdout.trim();
  assert.match(tag, /^v\d+\.\d+\.\d+$/, "no release tag in this checkout");
  const r = run([join(ROOT, "scripts", "compat.ts"), "release", tag.slice(1)]);
  assert.equal(r.code, 1, r.out);
  has(r.out, new RegExp(`${tag.replace(/\./g, "\\.")} already exists`));
});

test("H30 / H32: the GitHub API script makes the Release page by the recipe, without the GitHub CLI", async () => {
  const api = await import(pathToFileURL(join(ROOT, "scripts", "github-api.ts")).href);
  const SHA = "a".repeat(40);
  const OTHER = "b".repeat(40);
  const TAGOBJ = "c".repeat(40);
  /** A stand-in GitHub: a tag (annotated or not), maybe a Release; every call recorded. */
  const github = (opts: {
    tag?: "light" | "annotated" | "none";
    peels?: string;
    release?: boolean;
    moveAfterPost?: boolean;
    /** POST git/refs: 422 = another run made the ref meanwhile, as `raceTo`. */
    refStatus?: number;
    raceTo?: string;
  }) => {
    const calls: string[] = [];
    const bodies: unknown[] = [];
    let unlimited = 0;
    let released = opts.release ?? false;
    let peels = opts.peels ?? SHA;
    let tag = opts.tag ?? "light";
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    // It answers at once; `fetch`'s shape is a promise of that answer.
    const answer = (url: string | URL, init?: RequestInit): Response => {
      const path = String(url).replace("https://api.test/repos/o/r/", "");
      const method = init?.method ?? "GET";
      calls.push(`${method} ${path}`);
      if (!(init?.signal instanceof AbortSignal)) unlimited++;
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      if (path === "git/ref/tags/v9.9.9") {
        if (tag === "none") return json(404, { message: "Not Found" });
        return tag === "annotated"
          ? json(200, { object: { type: "tag", sha: TAGOBJ } })
          : json(200, { object: { type: "commit", sha: peels } });
      }
      if (path === "git/tags" && method === "POST") return json(201, { sha: TAGOBJ });
      if (path === "git/refs" && method === "POST") {
        const status = opts.refStatus ?? 201;
        tag = "annotated";
        if (status === 422) peels = opts.raceTo ?? peels;
        return json(status, {});
      }
      if (path === `git/tags/${TAGOBJ}`)
        return json(200, { object: { type: "commit", sha: peels } });
      if (path === "releases/tags/v9.9.9") {
        return released
          ? json(200, { tag_name: "v9.9.9", draft: false, html_url: "u" })
          : json(404, {});
      }
      if (path === "releases" && method === "POST") {
        released = true;
        if (opts.moveAfterPost) peels = OTHER;
        return json(201, {});
      }
      if (path.startsWith("commits/"))
        return path === "commits/v9.9.9" ? json(200, { sha: SHA }) : json(404, {});
      return json(500, {});
    };
    const fetchImpl = (url: string | URL, init?: RequestInit) => Promise.resolve(answer(url, init));
    const env = {
      repo: "o/r",
      token: "t",
      api: "https://api.test",
      fetch: fetchImpl,
      log: () => {},
    };
    return { env, calls, bodies, unlimited: () => unlimited };
  };
  const posts = (calls: string[]) => calls.filter((c) => c.startsWith("POST")).length;

  // 1. A new tag gets its page: the tag checked FIRST, created once, read back, the tag re-checked.
  const fresh = github({});
  assert.equal(await api.release(fresh.env, "v9.9.9", SHA, "9.9.9"), "created");
  assert.equal(fresh.calls[0], "GET git/ref/tags/v9.9.9", "the tag was not checked first");
  assert.equal(posts(fresh.calls), 1);
  assert.deepEqual(
    fresh.calls.slice(-2),
    ["GET releases/tags/v9.9.9", "GET git/ref/tags/v9.9.9"],
    "not read back",
  );
  //    An annotated tag is followed to its commit.
  assert.equal(
    await api.release(github({ tag: "annotated" }).env, "v9.9.9", SHA, "9.9.9"),
    "created",
  );
  // 2. A page already there is done, with no write (a re-run is safe).
  const again = github({ release: true });
  assert.equal(await api.release(again.env, "v9.9.9", SHA, "9.9.9"), "exists");
  assert.equal(posts(again.calls), 0, "an existing page was written again");
  // 3. Refused, with nothing written: no tag (POST would CREATE it), a tag on another commit, and
  //    a tag that moved while the page was made.
  for (const [what, opts, why] of [
    ["no tag", { tag: "none" as const }, /no tag v9\.9\.9/],
    ["a tag on another commit", { peels: OTHER }, /peels to b{40}, not the released/],
    [
      "an annotated tag on another commit",
      { tag: "annotated" as const, peels: OTHER },
      /peels to b{40}/,
    ],
  ] as const) {
    const g = github(opts);
    await assert.rejects(api.release(g.env, "v9.9.9", SHA, "9.9.9"), why, what);
    assert.equal(posts(g.calls), 0, `${what}: something was written`);
  }
  await assert.rejects(
    api.release(github({ moveAfterPost: true }).env, "v9.9.9", SHA, "9.9.9"),
    /moved/,
  );
  // 4. The read the release gate makes: a commit (none is null, not an error). (CI's push runs
  //    were read here too until ci.yml was retired, 2026-11-19, letter H37 (e).)
  assert.equal(await api.commitOf(github({}).env, "v9.9.9"), SHA);
  assert.equal(await api.commitOf(github({}).env, "release/v9.9.9"), null);
  assert.equal(api.ciRun, undefined, "ci-run is back, with no ci.yml to read");

  // 5. H33 (2026-11-10): CI makes the tag after its checks, by the REST API. A new tag: checked
  //    absent, the annotated object on THIS commit, its ref, read back.
  const made = github({ tag: "none" });
  assert.equal(await api.createTag(made.env, "v9.9.9", SHA), "created");
  assert.deepEqual(made.calls, [
    "GET git/ref/tags/v9.9.9",
    "POST git/tags",
    "POST git/refs",
    "GET git/ref/tags/v9.9.9",
    `GET git/tags/${TAGOBJ}`,
  ]);
  assert.deepEqual(made.bodies, [
    { tag: "v9.9.9", message: "v9.9.9", object: SHA, type: "commit" },
    { ref: "refs/tags/v9.9.9", sha: TAGOBJ },
  ]);
  //    Already on this commit (a re-run): done, nothing written.
  const rerun = github({ tag: "annotated" });
  assert.equal(await api.createTag(rerun.env, "v9.9.9", SHA), "exists");
  assert.equal(posts(rerun.calls), 0, "a re-run wrote the tag again");
  //    On another commit: refused, nothing written -- a release tag never moves.
  const moved = github({ peels: OTHER });
  await assert.rejects(api.createTag(moved.env, "v9.9.9", SHA), /already names b{40}.*never moves/);
  assert.equal(posts(moved.calls), 0);
  //    Another run made the ref meanwhile (422): judged as an existing tag, both ways.
  const raceSame = github({ tag: "none", refStatus: 422 });
  assert.equal(await api.createTag(raceSame.env, "v9.9.9", SHA), "exists");
  await assert.rejects(
    api.createTag(github({ tag: "none", refStatus: 422, raceTo: OTHER }).env, "v9.9.9", SHA),
    /never moves/,
  );
  //    Not a release tag, not a commit: refused before any request.
  for (const [t, s] of [
    ["9.9.9", SHA],
    ["v9.9", SHA],
    ["v9.9.9", "main"],
  ]) {
    const g = github({});
    await assert.rejects(api.createTag(g.env, t, s), /not a vX\.Y\.Z release tag|is not a commit/);
    assert.equal(g.calls.length, 0, `${t} ${s}: asked GitHub`);
  }
  // 6. Every request has a time limit (workspace best-practices 7.21): 30 s, as a signal.
  assert.equal(api.REQUEST_TIMEOUT_MS, 30_000);
  for (const g of [fresh, again, made, rerun, raceSame]) {
    assert.ok(g.calls.length > 0);
    assert.equal(g.unlimited(), 0, "a request without a time limit");
  }
});

test("review 2, group D: the release path checks what it publishes", () => {
  // The compat gate reads a type tsc wrote WITHOUT `export` because an export uses it: a field
  // removed from it went through as "patch". A throwaway package, the real compat.ts.
  const pkg = join(work, "compat-unexported");
  mkdirSync(join(pkg, "scripts"), { recursive: true });
  mkdirSync(join(pkg, "src"), { recursive: true });
  writeFileSync(
    join(pkg, "scripts", "compat.ts"),
    readFileSync(join(ROOT, "scripts", "compat.ts")),
  );
  symlinkSync(join(ROOT, "node_modules"), join(pkg, "node_modules"), "junction");
  writeFileSync(
    join(pkg, "jsr.json"),
    JSON.stringify({ version: "1.0.0", exports: { ".": "./src/a.ts" } }),
  );
  writeFileSync(
    join(pkg, "src", "a.ts"),
    "type Opts = { width: number; height: number };\nexport function area(o: Opts): number {\n  return o.width * o.height;\n}\n",
  );
  writeFileSync(join(pkg, "main.ts"), 'console.log("x 1\\n\\nUSAGE\\n  x <in>   run it");\n');
  const s = run([join(pkg, "scripts", "compat.ts"), "surface"], { cwd: pkg });
  assert.equal(s.code, 0, s.out);
  assert.match(
    s.out,
    /symbol\t\.\tOpts\ttypeAlias \(unexported, used by an export\)\t.*width: number/,
  );

  // npm and JSR resolve their dependencies from two files: a mismatch fails the build, first.
  const dep = join(work, "npm-build-deps");
  mkdirSync(join(dep, "scripts"), { recursive: true });
  for (const f of ["npm-build.ts", "jsr-api.ts"]) {
    writeFileSync(join(dep, "scripts", f), readFileSync(join(ROOT, "scripts", f)));
  }
  const jsr = JSON.parse(readFileSync(join(ROOT, "jsr.json"), "utf8"));
  const pj = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  writeFileSync(join(dep, "jsr.json"), JSON.stringify(jsr));
  writeFileSync(
    join(dep, "package.json"),
    JSON.stringify({ ...pj, dependencies: { ...pj.dependencies, "pdf-lib": "1.17.0" } }),
  );
  const b = run([join(dep, "scripts", "npm-build.ts")], { cwd: dep });
  assert.equal(b.code, 1, b.out);
  has(b.out, /disagree on a dependency/, /pdf-lib: package\.json 1\.17\.0, jsr\.json 1\.17\.1/);

  // The workflows, read for the gates that make a release publish what it checked -- as CODE
  // (review 4): comments gone, a trailing one too (`run: bun install # --ignore-scripts` satisfied
  // the check), and a folded `run: >-` or a `\` continuation joined onto one line (split, a correct
  // `--ignore-scripts` read as missing). A commented-out job header is then no job.
  // A `#` starts a comment only OUTSIDE quotes (review 5: `echo "step #1" && bun install` lost its
  // `bun install` to the stripper, and passed).
  const uncomment = (line: string) => {
    let quote = "";
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        if (ch === "\\" && quote === '"') i++;
        else if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
    }
    return line;
  };
  const code = (text: string) => {
    const out: string[] = [];
    let fold = -1;
    for (const raw of text.split("\n")) {
      const line = uncomment(raw).replace(/\s+$/, "");
      const indent = /^\s*/.exec(line)?.[0].length ?? 0;
      if (fold >= 0 && (line === "" || indent > fold)) {
        if (line !== "") out[out.length - 1] += ` ${line.trim()}`;
        continue;
      }
      fold = /^\s*(?:- )?run:\s*>[-+]?$/.test(line) ? indent : -1;
      out.push(line);
    }
    return out.join("\n").replace(/\\\n\s*/g, " ");
  };
  const yml = code(readFileSync(join(ROOT, ".github", "workflows", "publish.yml"), "utf8"));
  // Jobs are the keys under `jobs:`, any name GitHub allows (review 5: `[a-z-]+` missed `sign_1`,
  // whose steps -- id-token and all -- were read as part of the job above it).
  const JOB_KEY = /\n {2}([A-Za-z0-9_-]+):\n/g;
  const jobsText = yml.slice(yml.indexOf("\njobs:\n"));
  const job = (name: string) => {
    const at = jobsText.indexOf(`\n  ${name}:\n`);
    assert.ok(at >= 0, `no ${name} job`);
    const next = jobsText.slice(at + 4).search(/\n {2}[A-Za-z0-9_-]+:\n/);
    return next < 0 ? jobsText.slice(at) : jobsText.slice(at, at + 4 + next);
  };
  // H33 (owner, 2026-11-10): "the CI to check first, then push the tag, and then create the
  // release page from the tag, then publish the package to the registry". The job graph, in that
  // order, on a push to main -- no tag trigger (no machine tags), no "Run workflow".
  const head = yml.slice(0, yml.indexOf("\njobs:\n"));
  assert.match(
    head,
    /\non:\n {2}push:\n {4}branches: \[main\]\n/,
    "not triggered by a push to main",
  );
  assert.doesNotMatch(head, /\btags:|workflow_dispatch|pull_request/, "another trigger");
  assert.match(head, /\npermissions: \{\}\n/, "top-level permissions are not empty");
  const [checks, tagJob, release, jsrJob, npmBuild, npm] = [
    "checks",
    "tag",
    "release",
    "jsr",
    "npm-build",
    "npm",
  ].map(job);
  const jobs = [...jobsText.matchAll(JOB_KEY)].map((m) => m[1]);
  assert.deepEqual(jobs, ["checks", "tag", "release", "jsr", "npm-build", "npm"], "the jobs");
  assert.match(tagJob, /\n {4}needs: checks\n {4}if: needs\.checks\.outputs\.release == 'true'\n/);
  assert.match(release, /\n {4}needs: \[checks, tag\]\n/, "the page before the tag");
  assert.match(jsrJob, /\n {4}needs: \[checks, release\]\n/, "JSR before the page");
  assert.match(npmBuild, /\n {4}needs: \[checks, jsr\]\n/, "npm built before JSR has the version");
  assert.match(npm, /\n {4}needs: \[checks, jsr, npm-build\]\n/, "npm before JSR");
  //   U5: "is this a release" -- the version untagged, or tagged on THIS commit (a re-run); both
  //   registries free for a new one; JSR's own pre-publish checks; the npm package matched to the
  //   digest bump recorded -- and NO TESTS (H37 (e), owner 2026-11-17: "We want the CI to verify
  //   the version, then tag, create the release page and publish"; the gates run in `bun run
  //   release`, scripts/publish.ts step 6).
  assert.match(
    checks,
    /STATE=new; elif \[ "\$AT" = "\$GITHUB_SHA" \]; then STATE=rerun; else STATE=released/,
  );
  assert.match(
    checks,
    /registry\.npmjs\.org[\s\S]*\.time \| has\(\$v\)[\s\S]*NPM" != "free"/,
    "npm not asked",
  );
  assert.match(checks, /api\.jsr\.io[\s\S]*JSR" != "404"/, "JSR not asked");
  assert.match(checks, /deno publish --dry-run/, "no JSR dry run");
  assert.match(checks, /deno doc --lint/, "JSR's docs score unchecked");
  assert.match(checks, /deno check --doc --config jsr\.json/, "the JSDoc examples unchecked");
  assert.match(checks, /jsr-upload-check/, "no upload check");
  assert.match(
    checks,
    /npm:build\s+bun scripts\/npm-digest\.ts --check/,
    "npm unmatched before the tag",
  );
  assert.doesNotMatch(checks, /--config jsr\.json[^\n]*\n?[^\n]*deno publish(?! --dry-run)/);
  //   No workflow job runs a test, a gate or a suite (they run locally) -- and no job waits on one.
  const TESTS =
    /\bbun (?:run )?test\b|node --test|npm-prove|npm:prove|check-runtimes|\bruntimes\b|compat\.ts|format:check|run lint|run check\b|check-privacy|ci-run|actions: read/;
  for (const name of jobs) {
    const hit = TESTS.exec(job(name));
    assert.equal(hit?.[0], undefined, `${name} runs a test in CI: ${hit?.[0]}`);
  }
  const api = readFileSync(join(ROOT, "scripts", "github-api.ts"), "utf8");
  assert.doesNotMatch(api, /ci\.yml|ci-run/, "the script still reads ci.yml's runs");
  //   U6, U7: the tag and the page by the script alone, fetched at this commit; no clone, no
  //   install beside the write token (C30).
  assert.match(tagJob, /github-api\.ts" tag "\$\{TAG\}" "\$\{GITHUB_SHA\}"/);
  assert.match(release, /github-api\.ts" release "\$\{TAG\}" "\$\{GITHUB_SHA\}"/);
  for (const [name, text] of [
    ["tag", tagJob],
    ["release", release],
  ] as const) {
    assert.match(
      text,
      /raw\.githubusercontent\.com\/\$\{GITHUB_REPOSITORY\}\/\$\{GITHUB_SHA\}\/scripts\/github-api\.ts/,
    );
    assert.doesNotMatch(
      text,
      /git (clone|fetch|init)|actions\/checkout|\bbun\s+(i|install|add)\b|\bnpm\s+(ci|i|install)\b/,
      `${name}: the write-token job clones or installs`,
    );
  }
  //   Every job states its permissions; only jsr and npm may mint a token, only tag and release
  //   may write.
  for (const name of jobs) {
    const text = job(name);
    assert.match(text, /\n {4}permissions:\n/, `${name} states no permissions`);
    // As YAML values: quoted, or with more spaces, they are the same permission (review 5).
    assert.equal(
      /id-token:\s*["']?write\b/.test(text),
      ["jsr", "npm"].includes(name),
      `${name}: id-token`,
    );
    assert.equal(
      /contents:\s*["']?write\b/.test(text),
      ["tag", "release"].includes(name),
      `${name}: contents: write`,
    );
  }
  for (const [name, text] of [
    ["jsr", jsrJob],
    ["npm", npm],
  ] as const) {
    // Every way to install or run a package, not `bun install` alone (`npm ci`, `bun i`, `bunx`),
    // and any script run by path (review 5): only `node -p`, `deno publish`, and npm's own
    // publish run here. The ONE install, jsr's for "nodeModulesDir": "manual", runs no scripts
    // and is lockfile-exact (the recorded U8 exception, cmem/release.md).
    const hit =
      // Horizontal space only: a step named "… on npm" above a `run:` line is not `npm run`.
      /\bbun[ \t]+(?:i|install|add)\b(?![^\n]*--frozen-lockfile --ignore-scripts)|\bbunx\b|(?<![.\w-])bun[ \t]+(?!install\b)[\w./"$]|(?<![.\w-])node[ \t]+(?!-p\b)[\w./]|node_modules\/|(?<![.\w-])deno[ \t]+(?!publish\b)[a-z]|\bnpm[ \t]+(?:ci|i|install|exec|x|run|rebuild)\b|\bnpx\b|\b(?:pnpm|yarn)\b|npm:build|compat\.ts|jsr-upload-check/.exec(
        text,
      );
    assert.equal(
      hit?.[0],
      undefined,
      `${name} runs dependency code beside its publishing token: ${text.slice((hit?.index ?? 0) - 60, (hit?.index ?? 0) + 30)}`,
    );
  }
  assert.doesNotMatch(npm, /\bbun\s+(?:i|install|add)\b/, "the npm job installs");
  //   U8: each skips what its registry has (re-run safe), then reads the attestation back, FATAL.
  assert.match(jsrJob, /200\) echo "JSR already has[\s\S]*404\) deno publish ;;/);
  assert.match(
    jsrJob,
    /rekorLogId[\s\S]*has no provenance[^\n]*\n\s*exit 1/,
    "JSR's read-back is not fatal",
  );
  assert.match(npm, /CODE" = "200"[\s\S]*gitHead[\s\S]*npm publish --access public/);
  assert.match(
    npm,
    /dist\.attestations\.provenance[\s\S]*has no provenance attestation[^\n]*\n\s*exit 1/,
    "npm's read-back is not fatal",
  );
  assert.match(npm, /npm only ever publishes a version JSR has/);
  assert.doesNotMatch(yml, /continue-on-error/, "a step that cannot fail");
  //   Both publish jobs publish only the commit the tag peels to.
  for (const text of [jsrJob, npm]) {
    assert.match(text, /if \[ "\$AT" != "\$GITHUB_SHA" \]; then echo "::error::tag/);
  }
  //   U9: every downloaded tool pinned by version and sha256; no setup actions; the network
  //   requests limited in time (best-practices 7.21); a run never cancelled.
  const downloads = (
    yml.match(
      /curl [^\n]*-o "?\$RUNNER_TEMP\/\w+\.(zip|tar\.xz)"?|curl [^\n]*-o \/tmp\/fnm\.zip/g,
    ) ?? []
  ).length;
  const pins = (yml.match(/sha256sum -c -/g) ?? []).length;
  // 9 since 2026-11-19: npm-build installs Bun alone (no proof in CI, no Deno or fnm there).
  assert.ok(downloads >= 9 && pins === downloads, `${downloads} downloads, ${pins} digest checks`);
  assert.doesNotMatch(yml, /setup-(bun|deno|node)/, "a tool installed by an action, unpinned");
  for (const line of yml.split("\n").filter((l) => /\bcurl\s/.test(l))) {
    assert.match(line, /--max-time \d+/, `a request with no time limit: ${line.trim()}`);
  }
  assert.match(yml, /cancel-in-progress: false/);
  assert.match(head, /group: publish-\$\{\{ github\.sha \}\}/, "one group for every push of main");
  //   No machine tags, and nothing writes release/<tag> any more.
  assert.doesNotMatch(yml, /git push|refs\/heads\/release\//, "the workflow pushes");
  const pub = readFileSync(join(ROOT, "scripts", "publish.ts"), "utf8");
  assert.doesNotMatch(
    code(pub.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")),
    /"tag"|--force|"-f"/,
    "the release script tags or forces",
  );
  // CI only publishes (H37 (e), 2026-11-19): ci.yml, which ran every test on every push, is gone,
  // and no other workflow may bring the tests back.
  const workflows = readdirSync(join(ROOT, ".github", "workflows")).filter((f) =>
    /\.ya?ml$/.test(f),
  );
  assert.deepEqual(workflows, ["publish.yml"], "a workflow besides publish.yml");
  // Any spacing, and any form: `docker://` and a local `./action` are not commits either.
  assert.doesNotMatch(
    yml,
    /uses:\s+["']?(?!\S+@[0-9a-f]{40}["']?(?:\s|$))\S+/,
    "publish.yml: an action not pinned to a commit",
  );
  //   The package that ships is the one proven locally: its digest checked before it is kept
  //   (review 5's finding, answered by the digest since 2026-11-19 -- owner: "Digest match").
  assert.match(
    npmBuild,
    /npm:build[\s\S]*npm-digest\.ts --check[\s\S]*upload-artifact/,
    "the shipped package unmatched",
  );
  const bumpSrc = readFileSync(join(ROOT, "scripts", "bump.ts"), "utf8");
  assert.match(bumpSrc, /npm-digest\.ts", \["--write"\]/, "bump records no digest");
  // The CLI's two-letter name as a command word; `g[h]` keeps this line out of the workspace's
  // `git grep -w` re-check of the tree.
  assert.doesNotMatch(yml, /(^|[\s$(|;&])g[h]\s/m, "publish.yml calls the GitHub CLI");
  assert.doesNotMatch(yml, /\|\s*bash/, "an install script piped to bash");
});

// ── "a run of nothing is not a pass" ─────────────────────────────────────────

test("every control in tests/controls/ is exercised by a test above", () => {
  // Read from this file's own source, not from which tests happened to run: under a name filter
  // (`-t`, `--test-name-pattern`) the controls' tests may be filtered out, and the runtime set
  // made this fail for that alone (2026-11-06 review). A control no `control("…")` call names is
  // one no test runs, whatever the filter.
  const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
  const named = new Set([...source.matchAll(/\bcontrol\(\s*"([\w-]+)"/g)].map((m) => m[1]));
  const all = readdirSync(CONTROLS)
    .filter((f) => /^control-.*\.ts$/.test(f))
    .map((f) => f.replace(/\.ts$/, ""));
  assert.ok(all.length >= 6, `only ${all.length} control file(s) found`);
  assert.deepEqual(
    all.filter((c) => !named.has(c)),
    [],
    "control file(s) no test runs — add a test or retire the file",
  );
  // (A test naming a control that does not exist fails by itself: control() runs the generator and
  // asserts exit 0. A loop re-checking that here could not fail, and was removed 2026-11-07.)
});
