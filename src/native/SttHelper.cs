using System;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Windows.Globalization;
using Windows.Media.SpeechRecognition;

// Native Windows (WinRT) continuous speech-to-text helper for Mekan Terminal.
//
// The renderer cannot use the Web Speech API (Electron's Chromium has no Google
// speech key -> "network" error) and PowerShell cannot drive WinRT (STA
// message-pump deadlock + no event support). C# is the correct host: it
// subscribes to ResultGenerated and awaits the async ops cleanly.
//
// Protocol (stdout, UTF-8, one message per line, TAB-separated):
//   R\t<text>    final recognized phrase
//   H\t<text>    live hypothesis (partial)
//   S\t<state>   recognizer state change (SoundStarted, SpeechDetected, ...)
//   C\t<status>  continuous session completed (e.g. TimeoutExceeded)
//   E\t<message> error
// Control (stdin): a line "stop" (or EOF) stops recognition and exits.
//
// The session auto-restarts on completion so a natural pause in speech does not
// end recording; only an explicit "stop" does.
class SttHelper
{
    static readonly object OutLock = new object();
    static volatile bool _stopping = false;
    static SpeechRecognizer _rec;

    static void Emit(char kind, string payload)
    {
        lock (OutLock)
        {
            Console.Out.Write(kind);
            Console.Out.Write('\t');
            Console.Out.Write(payload ?? string.Empty);
            Console.Out.Write('\n');
            Console.Out.Flush();
        }
    }

    [STAThread]
    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        string langTag = args.Length > 0 ? args[0] : "pt-BR";

        try
        {
            var lang = new Language(langTag);
            _rec = new SpeechRecognizer(lang);
        }
        catch (Exception ex)
        {
            Emit('E', "recognizer-create: " + ex.Message);
            return 3;
        }

        var compile = _rec.CompileConstraintsAsync().AsTask().GetAwaiter().GetResult();
        if (compile.Status != SpeechRecognitionResultStatus.Success)
        {
            Emit('E', "compile: " + compile.Status);
            return 2;
        }

        _rec.StateChanged += (s, e) => Emit('S', e.State.ToString());
        _rec.HypothesisGenerated += (s, e) => Emit('H', e.Hypothesis.Text);
        _rec.ContinuousRecognitionSession.ResultGenerated += (s, e) =>
        {
            var text = e.Result.Text;
            if (!string.IsNullOrEmpty(text)) Emit('R', text);
        };
        _rec.ContinuousRecognitionSession.Completed += (s, e) =>
        {
            Emit('C', e.Status.ToString());
            // A pause makes the session complete; restart so recording keeps
            // going until the user explicitly stops.
            if (!_stopping) Task.Run(() => StartSession());
        };

        if (!StartSession()) return 4;

        // Block the main thread on stdin; recognition events fire on background
        // threads. A "stop" line or closed stdin ends the session.
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            if (line.Trim().Equals("stop", StringComparison.OrdinalIgnoreCase)) break;
        }

        _stopping = true;
        try { _rec.ContinuousRecognitionSession.StopAsync().AsTask().GetAwaiter().GetResult(); }
        catch { }
        return 0;
    }

    static bool StartSession()
    {
        if (_stopping) return false;
        try
        {
            _rec.ContinuousRecognitionSession.StartAsync().AsTask().GetAwaiter().GetResult();
            return true;
        }
        catch (Exception ex)
        {
            // Already-running is benign (a restart raced the previous session).
            var msg = ex.Message ?? string.Empty;
            if (msg.IndexOf("already", StringComparison.OrdinalIgnoreCase) >= 0) return true;
            Emit('E', "start: " + msg);
            return false;
        }
    }
}
