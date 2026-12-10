-- wrk: a different public IPv4 address on every request (mostly cache misses for the Valkey variant).
math.randomseed(os.time())
request = function()
  return wrk.format("GET", string.format("/%d.%d.%d.%d", math.random(1, 223), math.random(0, 255), math.random(0, 255), math.random(1, 254)))
end
