// SMM.exe. It runs src/launch.ts with the bundled Node and shows a message if SMM cannot start.
using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

internal static class Launcher
{
    [STAThread]
    private static int Main()
    {
        string directory = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(directory, "runtime", "node.exe");
        string launcher = Path.Combine(directory, "src", "launch.ts");

        try
        {
            var start = new ProcessStartInfo(File.Exists(node) ? node : "node.exe", "\"" + launcher + "\"")
            {
                WorkingDirectory = directory,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardError = true
            };
            using (Process child = Process.Start(start))
            {
                string error = child.StandardError.ReadToEnd();
                child.WaitForExit();
                if (child.ExitCode == 0) return 0;
                throw new InvalidOperationException(error.Trim());
            }
        }
        catch (Exception error)
        {
            MessageBox.Show("SMM could not start.\n\n" + error.Message, "SMM", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
