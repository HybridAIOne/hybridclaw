// Run pure function probes without exposing host APIs to the JS context.
import Foundation
import JavaScriptCore

while let line = readLine() {
    let context = JSContext()!
    let input = try JSONDecoder().decode(String.self, from: Data(line.utf8))
    let result = context.evaluateScript(input)
    print(context.exception == nil ? result?.toString() ?? "null" : "null")
}
