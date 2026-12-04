const http = require('node:http');
http.createServer((request, response) => {
  response.writeHead(request.url === '/' || request.url === '/health' ? 200 : 404, {'Content-Type': 'application/json'});
  response.end(JSON.stringify({fixture: process.env.ROLE, health: 'ready', revision: 2}));
}).listen(8080, '0.0.0.0');
