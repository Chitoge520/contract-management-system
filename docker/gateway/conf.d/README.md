Site files of the programs on this server. Each program's deploy script copies its own file here
(for example `contract-register.conf`), runs `nginx -t` and only then reloads nginx.
