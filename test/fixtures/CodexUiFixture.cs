using System;
using System.Diagnostics;

// Only the temporary test profile registers this executable.
class CodexUiFixture {
    static int Main(string[] args) {
        if (args.Length == 0) {
            Console.WriteLine("CLAUDE_CODE_FIXTURE_READY");
            Console.WriteLine(System.IO.Directory.GetCurrentDirectory());
            var input = Console.ReadLine();
            Console.WriteLine("CLAUDE_CODE_FIXTURE_ECHO " + input);
            Console.ReadLine();
            return 0;
        }
        if (Array.IndexOf(args, "--version") >= 0) {
            System.Threading.Thread.Sleep(250);
            Console.WriteLine("codex-cli fixture");
            return 0;
        }
        if (Array.IndexOf(args, "login") >= 0) return 0;
        if (Array.IndexOf(args, "models") >= 0) {
            Console.WriteLine("agy-fixture\tFixture model");
            return 0;
        }
        if (Array.IndexOf(args, "app-server") < 0) return 1;
        var command = new ProcessStartInfo(Environment.GetEnvironmentVariable("TRIODOCK_FIXTURE_NODE"));
        command.Arguments = "\"" + Environment.GetEnvironmentVariable("TRIODOCK_FIXTURE_CHILD") + "\" codex";
        command.UseShellExecute = false;
        using (var child = Process.Start(command)) {
            child.WaitForExit();
            return child.ExitCode;
        }
    }
}
