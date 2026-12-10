param([int]$Port)
$listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$Port)
try{$listener.Start();while($true){Start-Sleep -Seconds 1}}finally{$listener.Stop()}
