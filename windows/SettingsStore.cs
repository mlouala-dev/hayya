using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace Hayya
{
    using Values = Dictionary<string, object>;

    internal sealed class SettingsState
    {
        public long revision { get; set; }
        public bool migrated { get; set; }
        public Values values { get; set; }
        public string archive { get; set; }
        public string name { get; set; }
        public Values previous { get; set; }
        public string pending { get; set; }
        public string error { get; set; }
        public SettingsState() { values = new Values(); }
    }

    internal sealed class SettingsStore
    {
        internal readonly string Root, StatePath;
        readonly string mutexName;
        internal SettingsStore(string root)
        {
            Root = Path.GetFullPath(root);
            StatePath = Path.Combine(Root, "settings.json");
            mutexName = @"Local\Hayya.Settings." + Digest(Encoding.UTF8.GetBytes(Root.ToUpperInvariant()));
        }
        internal static JavaScriptSerializer Json() { return new JavaScriptSerializer { MaxJsonLength = 1024 * 1024 }; }
        static string Digest(byte[] bytes)
        {
            using (var hash = SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }
        internal SettingsState Read()
        {
            if (!File.Exists(StatePath)) return new SettingsState();
            using (var stream = new FileStream(StatePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var reader = new StreamReader(stream))
            {
                var state = Json().Deserialize<SettingsState>(reader.ReadToEnd());
                if (state == null || state.values == null) throw new InvalidDataException("Invalid Hayya settings file.");
                return state;
            }
        }
        internal SettingsState Update(Func<SettingsState, bool> edit)
        {
            using (var mutex = new Mutex(false, mutexName))
            {
                try { if (!mutex.WaitOne(5000)) throw new IOException("Hayya settings are busy. Please try again."); }
                catch (AbandonedMutexException) { }
                try
                {
                    var state = Read();
                    if (!edit(state)) return state;
                    state.revision++;
                    Directory.CreateDirectory(Root);
                    string temp = StatePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
                    try
                    {
                        File.WriteAllText(temp, Json().Serialize(state), new UTF8Encoding(false));
                        if (File.Exists(StatePath)) File.Replace(temp, StatePath, null);
                        else File.Move(temp, StatePath);
                    }
                    finally { if (File.Exists(temp)) File.Delete(temp); }
                    return state;
                }
                finally { mutex.ReleaseMutex(); }
            }
        }
        internal string ArchivePath(string id)
        {
            if (id == null || !Regex.IsMatch(id, @"\A[a-f0-9]{64}\z")) throw new InvalidDataException("Invalid mod identifier.");
            return Path.Combine(Root, "mods", id + ".hymod");
        }
        internal string StageArchive(Stream input)
        {
            const int limit = 32 * 1024 * 1024;
            using (var copy = new MemoryStream())
            {
                byte[] buffer = new byte[65536];
                int count;
                while ((count = input.Read(buffer, 0, buffer.Length)) > 0)
                {
                    if (copy.Length + count > limit) throw new InvalidDataException("Maximum mod size is 32 MiB.");
                    copy.Write(buffer, 0, count);
                }
                copy.Position = 0;
                using (var zip = new ZipArchive(copy, ZipArchiveMode.Read, true))
                {
                    var manifest = zip.GetEntry("mod.json");
                    if (manifest == null || manifest.Length > 65536 || zip.Entries.Count > 128 ||
                        zip.Entries.Any(e => e.Length > 16 * 1024 * 1024) || zip.Entries.Sum(e => e.Length) > 64 * 1024 * 1024)
                        throw new InvalidDataException("Invalid Hayya mod archive.");
                    using (var reader = new StreamReader(manifest.Open()))
                        if (Json().DeserializeObject(reader.ReadToEnd()) as Values == null) throw new InvalidDataException("Invalid mod manifest.");
                }
                var bytes = copy.ToArray();
                var id = Digest(bytes);
                var path = ArchivePath(id);
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                if (!File.Exists(path))
                {
                    string temp = path + Guid.NewGuid().ToString("N");
                    try {
                        File.WriteAllBytes(temp, bytes);
                        try { File.Move(temp, path); } catch (IOException) { if (!File.Exists(path)) throw; }
                    } finally { if (File.Exists(temp)) File.Delete(temp); }
                }
                return id;
            }
        }
        internal static void Merge(Values target, Values changes)
        {
            if (changes != null) foreach (var item in changes) target[item.Key] = item.Value;
        }
        internal SettingsState Apply(Values patch, string candidate)
        {
            return Update(s => {
                if (candidate == null && patch.Count == 0) return false;
                if (candidate != null) {
                    s.pending = candidate;
                    s.error = null;
                    if (candidate == "" && s.migrated) Unload(s);
                }
                Merge(s.values, patch);
                return true;
            });
        }
        static void Unload(SettingsState state)
        {
            if (state.previous != null) Merge(state.values, state.previous);
            state.archive = state.name = state.pending = null;
            state.previous = null;
        }
        internal SettingsState FromScene(Values message)
        {
            return Update(s => {
                var changes = message["values"] as Values;
                string operation = (string)message["op"];
                if (operation == "migrate") {
                    if (s.migrated) return false;
                    var edits = s.values;
                    s.values = changes ?? new Values();
                    s.archive = message["archive"] as string;
                    s.name = message["name"] as string;
                    s.previous = message["previous"] as Values;
                    if (s.pending == "") Unload(s);
                    Merge(s.values, edits);
                    s.migrated = true;
                } else {
                    if (!s.migrated || s.revision != Convert.ToInt64(message["revision"])) return false;
                    if (operation == "candidate" && s.pending != null) {
                        s.error = message["error"] as string;
                        if (s.error == null) {
                            if (s.previous == null) s.previous = new Values(s.values);
                            s.previous.Remove("playbackSpeed");
                            s.archive = s.pending;
                            s.name = message["name"] as string;
                            Merge(s.values, changes);
                        }
                        s.pending = null;
                    } else if (operation == "debugMod") {
                        s.archive = message["archive"] as string;
                        s.name = message.ContainsKey("name") ? message["name"] as string : null;
                        s.previous = message.ContainsKey("previous") ? message["previous"] as Values : null;
                        s.error = s.pending = null;
                        Merge(s.values, changes);
                    } else if (operation == "edit") Merge(s.values, changes);
                    else return false;
                }
                return true;
            });
        }
    }
}
