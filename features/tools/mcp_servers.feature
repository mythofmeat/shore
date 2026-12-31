Feature: Tools from MCP servers
  An MCP server is an outside program that offers tools. The config names each
  server, as a command Shore starts or a web address, and which characters may
  use its tools. A tool is called by its server and its own name, such as
  "mcp__garden__water".

  Background:
    Given the character "ada"

  Rule: A server is given as a command or as a web address, and never as both

    Scenario Outline: A server that can't be reached as given is refused
      Given the config has:
        """
        [mcp.garden]
        <settings>
        """
      When Shore reads the config
      Then Shore refuses the config because <reason>

      Examples:
        | settings                                             | reason                                             |
        | command = "beds"\nurl = "https://garden.example/mcp" | a server has a command or an address, and not both |
        | args = ["--quiet"]                                   | a server has a command or an address               |
        | command = "beds"\nbearer_token_env = "GARDEN_TOKEN"  | a token is only for a server at an address         |

    Scenario: A command's server gets little of the daemon's environment
      Given the config has:
        """
        [mcp.garden]
        command = "beds"
        env = { BED = "3" }
        """
      When Shore starts the server
      Then the server's environment has BED
      And of the daemon's environment it has only HOME, LOGNAME, PATH, SHELL, TERM and USER

    Scenario Outline: The folder that a command's server starts in
      Given the config has:
        """
        [mcp.garden]
        command = "beds"
        <settings>
        """
      When Shore starts the server
      Then it starts in <folder>

      Examples:
        | settings                    | folder                                               |
        | working_dir = "/srv/garden" | /srv/garden                                          |
        | working_dir = "garden"      | the folder "garden" in "plugins", in the data folder |

    Scenario Outline: A server at an address gets a token from the daemon's environment
      Given the config has:
        """
        [mcp.garden]
        url = "https://garden.example/mcp"
        bearer_token_env = "GARDEN_TOKEN"
        """
      And the daemon's environment has <variable>
      When Shore connects to the server
      Then its requests <requests>

      Examples:
        | variable        | requests                                             |
        | GARDEN_TOKEN    | carry the token from GARDEN_TOKEN                    |
        | no GARDEN_TOKEN | carry no token, and the log warns that it is not set |

    Scenario: A command's server can run as a user of its own
      Given the config has:
        """
        [mcp.garden]
        command = "beds"
        user = "garden"
        """
      When Shore starts the server
      Then the server runs as the user "garden"
      And HOME, LOGNAME, SHELL and USER in its environment are that user's

  Rule: A character sees and calls only the servers its own config defines

    Scenario: Each character has its own servers
      Given ada's config defines and grants the MCP server "garden"
      And bea's config defines and grants the MCP server "house"
      When the user sends a message to ada
      Then the model is offered the tools of "garden", and none of "house"

    Scenario: Every tool of a server can be granted by the server's name
      Given the config defines the MCP server "garden" with the tools "water" and "plant"
      And ada's config has:
        """
        [tools]
        mcp = ["garden"]
        """
      When the user sends a message
      Then the model is offered "mcp__garden__water" and "mcp__garden__plant"

    Scenario: A grant for a server that isn't defined is warned about
      Given ada's config grants the tools of the MCP server "shed", and no config defines it
      When Shore reads the config
      Then Shore warns that the grant matches no tools

  Rule: A server that fails doesn't cost the others their tools

    Background:
      Given ada's config defines and grants the MCP servers "garden" and "house"

    Scenario: The other servers' tools are there
      Given "house" can't be reached
      When Shore starts
      Then the model is offered the tools of "garden"

    Scenario: A server that couldn't be reached is tried again until it answers
      Given "house" can't be reached when Shore starts
      When "house" can be reached again
      Then Shore connects to it by itself, trying at growing intervals of up to about a minute
      And the model is offered the tools of "house" from then on

    Scenario: The status shows how each server stands
      Given "house" can't be reached
      When the user runs "shore status --section mcp"
      Then the command shows "garden" as connected with its number of tools
      And "house" as unavailable, with why and when it is tried next

  Rule: A call to a server that stops answering fails and is not made again

    Scenario: A server at a web address is reached again for the next call
      Given ada's config grants the MCP server "garden", which is at a web address
      When ada calls a tool of "garden" and the server stops answering
      Then the model is told that the call failed
      And Shore connects to "garden" again at once, so that the next call goes through

    Scenario: A command's server is started again in the background
      Given ada's config grants the MCP server "garden", which is a command
      When ada calls a tool of "garden" and the server stops
      Then the model is told that the call failed
      And Shore starts the server again in the background

    Scenario Outline: A call that runs out of time says whether it may still be running
      Given the MCP tool "<tool>" <kind>
      When the call of "<tool>" runs past its time limit
      Then the model is told that <answer>

      Examples:
        | tool  | kind                             | answer                                       |
        | look  | is marked as one that only reads | the call timed out                           |
        | water | isn't marked as safe to repeat   | the call timed out, and may still be running |

  Rule: The parts of a result a model can take are passed on

    Scenario: Text and pictures go to the model
      When an MCP tool answers with text and a PNG picture
      Then the model is sent the text and the picture

    Scenario Outline: A part the model can't take is named instead
      When an MCP tool answers with <part>
      Then the result says that <note>

      Examples:
        | part                        | note                                           |
        | a sound                     | the sound was left out, with its type and size |
        | a picture in the BMP format | the picture was left out, with its type        |
        | a file that isn't text      | the file was left out, with its type and size  |

    Scenario: An error the tool reports goes to the model as an error
      When an MCP tool answers that it failed, with why
      Then the model gets an error with what the tool said
