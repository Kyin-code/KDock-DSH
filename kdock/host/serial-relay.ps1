# KDock serial relay.
#
# Bridge protocol (line oriented, ASCII only):
#   stdout: OK OPEN | RX <base64> | ERR <message> | OK CLOSED
#   stdin : TX <base64> | DTR <0|1> | RTS <0|1> | CLOSE
#
# A tiny compiled C# relay owns the port because PowerShell cannot read stdin
# and the serial stream at the same time without blocking either side.
param(
    [Parameter(Mandatory = $true)][string]$Port,
    [int]$Baud = 115200,
    [string]$Parity = 'None',
    [int]$DataBits = 8,
    [string]$StopBits = 'One',
    [string]$Handshake = 'None',
    [int]$Dtr = 1,
    [int]$Rts = 0
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
try { [Console]::InputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$source = @'
using System;
using System.IO;
using System.IO.Ports;
using System.Text;
using System.Threading;

public static class KdockSerialRelay
{
    private static SerialPort port;
    private static StreamWriter writer;

    private static void Say(string line)
    {
        try { writer.WriteLine(line); writer.Flush(); } catch { }
    }

    public static int Run(string name, int baud, string parity, int dataBits, string stopBits,
                          string handshake, bool dtr, bool rts)
    {
        writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        try
        {
            port = new SerialPort(name, baud, (Parity)Enum.Parse(typeof(Parity), parity, true),
                                  dataBits, (StopBits)Enum.Parse(typeof(StopBits), stopBits, true));
            port.Handshake = (Handshake)Enum.Parse(typeof(Handshake), handshake, true);
            port.ReadTimeout = 250;
            port.WriteTimeout = 5000;
            port.DtrEnable = dtr;
            port.RtsEnable = rts;
            port.Open();
        }
        catch (Exception error)
        {
            Say("ERR " + error.Message.Replace("\r", " ").Replace("\n", " "));
            return 2;
        }

        Say("OK OPEN");

        Thread reader = new Thread(delegate()
        {
            byte[] buffer = new byte[8192];
            try
            {
                while (true)
                {
                    int read = port.Read(buffer, 0, buffer.Length);
                    if (read > 0)
                    {
                        Say("RX " + Convert.ToBase64String(buffer, 0, read));
                    }
                }
            }
            catch (TimeoutException) { }
            catch (Exception error)
            {
                Say("ERR " + error.Message.Replace("\r", " ").Replace("\n", " "));
            }
        });
        reader.IsBackground = true;
        reader.Start();

        try
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                int space = line.IndexOf(' ');
                string command = space < 0 ? line : line.Substring(0, space);
                string argument = space < 0 ? string.Empty : line.Substring(space + 1).Trim();
                try
                {
                    if (command == "TX")
                    {
                        byte[] bytes = Convert.FromBase64String(argument);
                        port.Write(bytes, 0, bytes.Length);
                    }
                    else if (command == "DTR") { port.DtrEnable = argument == "1"; }
                    else if (command == "RTS") { port.RtsEnable = argument == "1"; }
                    else if (command == "CLOSE") { break; }
                }
                catch (Exception error)
                {
                    Say("ERR " + error.Message.Replace("\r", " ").Replace("\n", " "));
                }
            }
        }
        finally
        {
            try { if (port.IsOpen) port.Close(); } catch { }
            Say("OK CLOSED");
        }
        return 0;
    }
}
'@

Add-Type -TypeDefinition $source -Language CSharp | Out-Null

$exit = [KdockSerialRelay]::Run(
    $Port,
    $Baud,
    $Parity,
    $DataBits,
    $StopBits,
    $Handshake,
    ($Dtr -ne 0),
    ($Rts -ne 0)
)
exit $exit
