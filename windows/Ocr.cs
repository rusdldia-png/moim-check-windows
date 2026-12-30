using System;
using System.IO;
using System.Text;
using System.Linq;
using Windows.Foundation;
using System.Web.Script.Serialization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Globalization;
using Windows.Storage.Streams;

class OfflineText {
    static T Complete<T>(IAsyncOperation<T> operation) {
        var timer = System.Diagnostics.Stopwatch.StartNew();
        while (operation.Status == AsyncStatus.Started) {
            if (timer.ElapsedMilliseconds > 14000) { operation.Cancel(); throw new TimeoutException(); }
            System.Threading.Thread.Sleep(8);
        }
        return operation.GetResults();
    }
    static string[] Read(byte[] bytes) {
        using (var stream = new InMemoryRandomAccessStream()) {
            using (var writer = new DataWriter(stream)) {
                writer.WriteBytes(bytes);
                Complete<uint>(writer.StoreAsync());
                writer.DetachStream();
            }
            stream.Seek(0);
            var decoder = Complete<BitmapDecoder>(BitmapDecoder.CreateAsync(stream));
            var limit = Math.Min(OcrEngine.MaxImageDimension, 4800u);
            if (decoder.PixelWidth > limit || decoder.PixelHeight > limit ||
                (long)decoder.PixelWidth * decoder.PixelHeight > 16000000) throw new InvalidDataException();
            var engine = OcrEngine.TryCreateFromLanguage(new Language("ko-KR"));
            if (engine == null) throw new InvalidOperationException();
            using (var bitmap = Complete<SoftwareBitmap>(decoder.GetSoftwareBitmapAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied))) {
                var result = Complete<OcrResult>(engine.RecognizeAsync(bitmap));
                return result.Lines.Select(line => line.Text.Trim()).Where(s => s.Length != 0).ToArray();
            }
        }
    }
    static int Main() {
        Console.OutputEncoding = new UTF8Encoding(false);
        try {
            using (var input = Console.OpenStandardInput())
            using (var bytes = new MemoryStream()) {
                byte[] part = new byte[32768]; int count;
                while ((count = input.Read(part, 0, part.Length)) > 0) {
                    if (bytes.Length + count > 8 * 1024 * 1024) return 2;
                    bytes.Write(part, 0, count);
                }
                Console.WriteLine(new JavaScriptSerializer().Serialize(Read(bytes.ToArray())));
                return 0;
            }
        } catch (InvalidOperationException) { Console.Error.WriteLine("Windows 한국어 문자 인식 기능이 필요합니다."); return 3; }
        catch { Console.Error.WriteLine("명단 부분을 잘라 PNG 또는 JPG로 다시 시도해 주세요."); return 4; }
    }
}
