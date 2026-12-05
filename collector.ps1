param([int]$RankingSeconds=10,[int]$LogicalCount=16)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
function Read-Cim($class,$namespace='root/cimv2',$filter='',$properties=@()) {
    try { $options=@{ClassName=$class;Namespace=$namespace;ErrorAction='Stop'}; if($filter){$options.Filter=$filter}; if($properties.Count){$options.Property=$properties}; @(Get-CimInstance @options) } catch { @() }
}
function Valid($v) { if($null -eq $v -or [double]$v -lt 0 -or [double]$v -ge 4294967295){return $null};return [double]$v }
function Battery-Record($records,$instance) {
    if($instance){return $records | Where-Object {$_.InstanceName -eq $instance} | Select-Object -First 1}
    if(@($records).Count -eq 1){return $records | Select-Object -First 1}
    return $null
}
$native=$false
try { Add-Type -Path (Join-Path $PSScriptRoot 'src/PerformanceCounters.cs'); [PulseCounters]::Start(); $native=$true } catch {}
$gpuCards=@(Read-Cim 'Win32_VideoController' | ForEach-Object Name)
$system=Read-Cim 'Win32_ComputerSystem'
$physicalIds=@(Read-Cim 'Win32_NetworkAdapter' | Where-Object PhysicalAdapter | ForEach-Object GUID)
$batteryInfo=@();$batteryFull=@();$cycle=@()
$sensorNamespace=$null;$nextSlow=0;$nextPerf=0;$nextDisk=0;$battery=$null;$perf=$null;$rankingAt=$null;$disks=@()
$temperatureCpu=$null;$temperatureGpu=$null;$cpuPower=$null;$fans=@()
try {
while($true) {
    $started=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if($started -ge $nextDisk) {
        # Some drivers fail full BatteryStaticData queries on unrelated fields.
        # Request only capacity fields, and refresh on swap.
        $batteryInfo=@(Read-Cim 'BatteryStaticData' 'root/wmi' -properties @('InstanceName','DesignedCapacity','Capabilities'))
        $batteryFull=@(Read-Cim 'BatteryFullChargedCapacity' 'root/wmi' -properties @('InstanceName','FullChargedCapacity'))
        $cycle=@(Read-Cim 'BatteryCycleCount' 'root/wmi' -properties @('InstanceName','CycleCount'))
        $disks=@(Read-Cim 'Win32_LogicalDisk' 'root/cimv2' 'DriveType=3' | Where-Object { $_.Size -gt 0 } | ForEach-Object { @{name=$_.DeviceID;label=$_.VolumeName;total=[double]$_.Size;free=[double]$_.FreeSpace} })
        if(!$sensorNamespace){foreach($ns in @('root/LibreHardwareMonitor','root/OpenHardwareMonitor')){if(@(Read-Cim 'Sensor' $ns).Count){$sensorNamespace=$ns;break}}}
        $nextDisk=$started+60000
    }
    if($started -ge $nextPerf) {
        if($native){try{$sample=[PulseCounters]::Sample($LogicalCount);if($null -ne $sample){$perf=$sample;$rankingAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}}catch{}}
        $nextPerf=$started+$RankingSeconds*1000
    }
    if($started -ge $nextSlow) {
        $bat=@(Read-Cim 'BatteryStatus' 'root/wmi' | Where-Object Active)
        $winBat=@(Read-Cim 'Win32_Battery')
        if($bat.Count -or $winBat.Count){
            $b=$bat | Select-Object -First 1;$w=$winBat | Select-Object -First 1
            $voltage=Valid $b.Voltage;if($voltage -gt 0){$voltage=$voltage/1000}else{$voltage=$null}
            $rate=$null;if($b.Discharging){$rate=Valid $b.DischargeRate}elseif($b.Charging){$rate=Valid $b.ChargeRate}elseif($b.PowerOnline){$rate=0}
            if($null -ne $rate){$rate=$rate/1000}
            $current=$null;if($null -ne $rate -and $null -ne $voltage){$current=$rate/$voltage}
            $status='unknown';if($b.Discharging){$status='discharging'}elseif($b.Charging){$status='charging'}elseif($b.PowerOnline -or $w.BatteryStatus -eq 2){$status='plugged'}
            $info=Battery-Record $batteryInfo $b.InstanceName
            $full=Battery-Record $batteryFull $b.InstanceName
            $batteryCycle=Battery-Record $cycle $b.InstanceName
            $relative=$null -ne $info.Capabilities -and ([long]$info.Capabilities -band 0x40000000) -ne 0
            $design=Valid $info.DesignedCapacity;$fullCapacity=Valid $full.FullChargedCapacity
            if($relative){$design=$null;$fullCapacity=$null}
            $battery=@{percent=(Valid $w.EstimatedChargeRemaining);voltage=$voltage;current=$current;power=$rate;status=$status;remainingMWh=$(if($relative){$null}else{Valid $b.RemainingCapacity});designMWh=$design;fullMWh=$fullCapacity;capacityRelative=$relative;cycles=(Valid $batteryCycle.CycleCount);powerOnline=$b.PowerOnline}
        } else {$battery=$null}
        $temperatureCpu=$null;$temperatureGpu=$null;$cpuPower=$null;$fans=@()
        if($sensorNamespace){
            $sensors=@(Read-Cim 'Sensor' $sensorNamespace)
            $cpuTemps=@($sensors | Where-Object {$_.SensorType -eq 'Temperature' -and $_.Parent -match '/(intelcpu|amdcpu)/' -and $_.Value -gt 0})
            $gpuTemps=@($sensors | Where-Object {$_.SensorType -eq 'Temperature' -and $_.Parent -match '/gpu' -and $_.Value -gt 0})
            if($cpuTemps.Count){$temperatureCpu=($cpuTemps | Measure-Object Value -Maximum).Maximum}
            if($gpuTemps.Count){$temperatureGpu=($gpuTemps | Measure-Object Value -Maximum).Maximum}
            $watts=$sensors | Where-Object {$_.SensorType -eq 'Power' -and $_.Parent -match '/(intelcpu|amdcpu)/' -and $_.Name -match 'Package'} | Select-Object -First 1
            if($watts){$cpuPower=[double]$watts.Value}
            $fans=@($sensors | Where-Object {$_.SensorType -eq 'Fan'} | ForEach-Object {@{name=$_.Name;rpm=[double]$_.Value}})
        }
        $nextSlow=$started+[Math]::Max(5000,$RankingSeconds*1000)
    }
    $adapters=@();[double]$received=0;[double]$sent=0
    foreach($nic in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()){
        if($nic.OperationalStatus -ne 'Up' -or $nic.NetworkInterfaceType -notin @('Ethernet','Wireless80211')){continue}
        if($physicalIds.Count -and $nic.Id -notin $physicalIds){continue}
        try{$stats=$nic.GetIPStatistics();$received+=$stats.BytesReceived;$sent+=$stats.BytesSent;$adapters+=@{id=$nic.Id;name=$nic.Name;description=$nic.Description;speed=[double]$nic.Speed;type=[string]$nic.NetworkInterfaceType}}catch{}
    }
    $result=@{
        model=($system | Select-Object -First 1).Model
        network=@{time=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();received=$received;sent=$sent;adapters=$adapters}
        battery=$battery;disks=$disks
        gpu=@{name=($gpuCards -join ' / ');usage=$perf.GpuUsage;dedicated=$perf.Dedicated;shared=$perf.Shared;temperature=$temperatureGpu}
        sensors=@{cpuTemperature=$temperatureCpu;cpuPower=$cpuPower;source=$sensorNamespace;fans=$fans}
        diskIO=@{read=$perf.DiskRead;write=$perf.DiskWrite}
        processes=$perf.Processes
        topApps=@{cpu=@($perf.Cpu);gpu=@($perf.Gpu);memory=@($perf.Memory);cpuAvailable=($perf.CpuAvailable -eq $true);gpuAvailable=($perf.GpuAvailable -eq $true);memoryAvailable=($perf.MemoryAvailable -eq $true)}
        sampling=@{basicSeconds=2;rankingSeconds=$RankingSeconds;rankingAt=$rankingAt;nativeCounters=$native}
    }
    [Console]::WriteLine(($result | ConvertTo-Json -Compress -Depth 7))
    $duration=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$started
    Start-Sleep -Milliseconds ([Math]::Max(100,2000-$duration))
}
} finally {if($native){[PulseCounters]::Stop()}}
