Feature: The wording of Shore's own texts
  Shore writes texts of its own into what a model is sent, such as the time
  before a message, its own parts of the system prompt and what each tool does.
  Each text has a name. The user can put their own wording in its place, or
  switch it off.

  Rule: A text is Shore's wording until the config says otherwise

    Scenario: The user's wording takes its place
      Given the file "texts/time.md" says "It is {{now}} here"
      And the config has:
        """
        [texts]
        time = "texts/time.md"
        """
      When Shore puts the text "time" in front of a message
      Then the model reads "It is ... here", with the time in it

    Scenario: A text that is switched off is left out
      Given the config has:
        """
        [texts]
        reminders = false
        """
      When Shore makes the system prompt of a new thread
      Then the prompt has no reminders

    Scenario: Each character can have wording of its own
      Given the characters "ada" and "bea"
      And ada's own config replaces the text "time"
      When Shore puts the text "time" in front of a message to each of them
      Then ada's model reads the user's wording
      And bea's model reads Shore's wording

    Scenario: An edited file counts from the next message
      Given the text "time" is replaced by the file "texts/time.md"
      And the user has edited that file while Shore was running
      When Shore puts the text "time" in front of the next message
      Then the model reads the new wording

  Rule: A mistake is refused before anything is sent to a model

    Scenario Outline: The config is refused
      Given the config sets the text "<text>" to <value>
      When Shore starts
      Then Shore refuses to start, and says <what>

      Examples:
        | text         | value      | what                                 |
        | greeting     | "hello.md" | that there is no text with that name |
        | thread_title | false      | that this text can't be switched off |
        | time         | 3          | that it takes a file, or false       |

    Scenario: A text that an older release had is passed over
      Given the config still sets the text "feed_reply", which Shore no longer has
      When Shore starts
      Then Shore starts as if it weren't there

    Scenario: The file can't be read
      Given the text "time" is replaced by a file that isn't there
      When the user sends "Hello" in the thread "Garden"
      Then the user is told which text it is, and that its file can't be read
      And the model is sent nothing

  Rule: The wording can hold values and conditions

    Scenario Outline: A name in double braces is replaced by its value
      Given the wording is "<wording>"
      When <when>
      Then the model reads "<reads>"

      Examples:
        | wording                                     | when                 | reads              |
        | Project {{name}}                            | the project is House | Project House      |
        | {{#if files}}With files{{else}}Empty{{/if}} | it has files         | With files         |
        | {{#if files}}With files{{else}}Empty{{/if}} | it has no files      | Empty              |
        | Project {{colour}}                          | there is no "colour" | Project {{colour}} |

    Scenario Outline: A wording that comes out blank
      Given the wording of <text> comes out blank
      When Shore needs it for a request
      Then <result>

      Examples:
        | text                               | result                               |
        | a text that can be switched off    | it is left out                       |
        | a text that Shore can't do without | the request fails and names the text |

    Scenario: What a tool does can depend on the other tools
      Given the text "tool_read" is replaced by:
        """
        Reads a file.{{#if bash}} To search, use {{bash}}.{{/if}}
        """
      When a character without the tool bash is asked something
      Then its model reads only "Reads a file."

    Scenario: A parameter of a tool has a text of its own
      Given the text "tool_read_file_path" is switched off
      When a character with the tool read is asked something
      Then its model sees the parameter "file_path" without a description

  Rule: "shore config texts" shows the wording and what an update changed

    Scenario: The list of texts
      When the user runs "shore config texts"
      Then it lists every text, with where it is used
      And it says for each whether the wording is Shore's, the user's or the Claude CLI's, or that it is off

    Scenario: One text
      Given the user replaced the text "time"
      When the user runs "shore config texts time"
      Then it shows the wording in use, the values that it can hold and Shore's own wording

    Scenario: An update that reworded a text
      Given an update of Shore gave the text "reminders" other wording
      And the user hasn't replaced that text
      When the user runs "shore config texts"
      Then "reminders" is listed first, as changed
      And it stays so until the user runs "shore config texts --seen"
