import Foundation

/**
 * Streamed uploads (AquillaAudioModule.kt's uploadFile / uploadFilePart): URLSession reads the body from a file, so a
 * long recording is never loaded into memory. Results are ["status": Double, "body": String]: status 0 = no answer
 * (no connection, or it dropped), -1 = refused on the phone (the file is missing). Call from a background queue (it
 * blocks); one upload at a time is the caller's job.
 *
 * A part (bytes [offset, offset + length)) is first copied, 64 KB at a time, to a temporary file that is sent and
 * deleted: URLSession can only stream a whole file.
 */
enum Uploads {
  private static let missing = "The recording's file is missing on this phone"

  private static let session: URLSession = {
    let c = URLSessionConfiguration.default
    c.timeoutIntervalForRequest = 120
    c.timeoutIntervalForResource = 60 * 60
    c.waitsForConnectivity = false
    return URLSession(configuration: c)
  }()

  static func result(_ status: Int, _ body: String) -> [String: Any] {
    ["status": Double(status), "body": body]
  }

  static func uploadFile(url: String, path: String, contentType: String, authorization: String) -> [String: Any] {
    guard FileManager.default.fileExists(atPath: path) else { return result(-1, missing) }
    guard let u = URL(string: url) else { return result(0, "Not a URL") }
    var req = URLRequest(url: u)
    req.httpMethod = "PUT"
    req.setValue(contentType, forHTTPHeaderField: "Content-Type")
    if !authorization.isEmpty { req.setValue(authorization, forHTTPHeaderField: "Authorization") }
    return send(req, file: URL(fileURLWithPath: path))
  }

  static func uploadFilePart(url: String, method: String, path: String, offset: Double, length: Double, contentType: String, authorization: String, headersJson: String) -> [String: Any] {
    guard FileManager.default.fileExists(atPath: path) else { return result(-1, missing) }
    let from = UInt64(max(0, offset))
    let count = UInt64(max(0, length))
    let size = UInt64(Files.fileSize(path))
    if offset < 0 || length < 0 || from + count > size {
      return result(-1, "The recording's file on this phone is shorter than the part asked for")
    }
    var extra: [String: Any] = [:]
    if !headersJson.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      guard let data = headersJson.data(using: .utf8),
            let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
        return result(-1, "The extra headers weren't a JSON object")
      }
      extra = obj
    }
    guard let u = URL(string: url) else { return result(0, "Not a URL") }
    var req = URLRequest(url: u)
    req.httpMethod = method.uppercased()
    if !contentType.isEmpty { req.setValue(contentType, forHTTPHeaderField: "Content-Type") }
    if !authorization.isEmpty { req.setValue(authorization, forHTTPHeaderField: "Authorization") }
    for (name, value) in extra { req.setValue("\(value)", forHTTPHeaderField: name) }

    let part = FileManager.default.temporaryDirectory.appendingPathComponent("part-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: part) }
    do {
      try copyRange(from: path, offset: from, count: count, to: part)
    } catch {
      return result(-1, error.localizedDescription)
    }
    return send(req, file: part)
  }

  private static func copyRange(from path: String, offset: UInt64, count: UInt64, to target: URL) throws {
    guard FileManager.default.createFile(atPath: target.path, contents: nil),
          let input = FileHandle(forReadingAtPath: path) else {
      throw AquillaAudioError.message("The recording's file couldn't be read")
    }
    defer { try? input.close() }
    let output = try FileHandle(forWritingTo: target)
    defer { try? output.close() }
    try input.seek(toOffset: offset)
    var left = count
    while left > 0 {
      let chunk = try input.read(upToCount: Int(min(64 * 1024, left))) ?? Data()
      if chunk.isEmpty { throw AquillaAudioError.message("The recording's file ended early") }
      try output.write(contentsOf: chunk)
      left -= UInt64(chunk.count)
    }
  }

  private static func send(_ req: URLRequest, file: URL) -> [String: Any] {
    let done = DispatchSemaphore(value: 0)
    var answer = result(0, "No connection")
    let task = session.uploadTask(with: req, fromFile: file) { data, response, error in
      defer { done.signal() }
      if let error {
        answer = result(0, error.localizedDescription)
        return
      }
      guard let http = response as? HTTPURLResponse else { return }
      let body = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
      answer = result(http.statusCode, String(body.prefix(2000)))
    }
    task.resume()
    done.wait()
    return answer
  }
}
